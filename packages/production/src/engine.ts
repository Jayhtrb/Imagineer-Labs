import {
  type CapabilityBudgetEstimate,
  type CapabilityContext,
  type CapabilityRegistry,
  type CapabilityResult,
  CapabilityError,
} from "./capabilities";
import {
  combineBudgetEstimates,
  evaluateBudget,
  scaleBudgetEstimate,
  summarizeBudgetUsage,
  type BudgetViolation,
} from "./budget";
import { isTestProviderOutput } from "./provider-safety";
import {
  type Deliverable,
  type ProductionEventRecord,
  type ProductionPlan,
  type ProductionRunRecord,
  type ProductionRunStatus,
  type ProductionStageRecord,
  type StageStatus,
  type UsageRecord,
  isTerminalRunStatus,
  isTerminalStageStatus,
} from "./schema";

/**
 * Persistence boundary for the orchestrator. The web app implements this with
 * Supabase; tests and offline demos use an in-memory store. The interface is
 * intentionally small so stage locking, cancellation and recovery semantics
 * stay in one place (this file) and can be unit tested.
 */
export interface ProductionStore {
  getRun(runId: string): Promise<ProductionRunRecord | null>;
  updateRun(runId: string, patch: Partial<ProductionRunRecord>): Promise<void>;
  listStages(runId: string): Promise<ProductionStageRecord[]>;
  updateStage(stageId: string, patch: Partial<ProductionStageRecord>): Promise<void>;
  appendEvent(event: ProductionEventRecord): Promise<void>;
  /**
   * Acquires the per-run execution lock. Must be atomic (compare-and-set):
   * returns true only when the run is unlocked or its lock is older than
   * `staleBeforeIso`. `nowIso` is stored as the new lock timestamp.
   */
  tryLockRun(
    runId: string,
    ownerId: string,
    nowIso: string,
    staleBeforeIso: string,
  ): Promise<boolean>;
  unlockRun(runId: string, ownerId: string): Promise<void>;
}

export interface ProductionOrchestratorOptions {
  now?: () => number;
  /** A run lock older than this may be stolen (crashed executor). */
  lockTtlMs?: number;
  /** A "running" stage older than this is treated as abandoned. */
  staleStageMs?: number;
  /** Maximum stage executions/polls per advance() call. */
  maxSteps?: number;
  /**
   * Standard invocation adapter (approval, permissions, timeouts, credential
   * isolation). When omitted the registry is invoked directly (tests/legacy).
   */
  invokeCapability?: (
    capabilityId: string,
    context: CapabilityContext,
  ) => Promise<CapabilityResult>;
}

export interface AdvanceResult {
  status: ProductionRunStatus | "locked" | "missing";
  executed: string[];
  waiting: string[];
  failed: string[];
  progress: number;
}

export type StageActionResult = { ok: true } | { ok: false; reason: string };

const DEFAULT_LOCK_TTL_MS = 120_000;
const DEFAULT_STALE_STAGE_MS = 180_000;
const DEFAULT_MAX_STEPS = 4;

/** 0..1 progress: terminal stages count 1, running/waiting stages 0.5. */
export function computeProgress(stages: readonly ProductionStageRecord[]): number {
  if (stages.length === 0) return 0;
  let weight = 0;
  for (const stage of stages) {
    if (isTerminalStageStatus(stage.status)) weight += 1;
    else if (stage.status === "running" || stage.status === "waiting") weight += 0.5;
  }
  return Math.min(1, Math.round((weight / stages.length) * 1000) / 1000);
}

/** Merges usage records; costs are only summed from known values. */
function mergeUsage(
  previous: readonly UsageRecord[],
  next: readonly UsageRecord[] | undefined,
): UsageRecord[] {
  return [...previous, ...(next ?? [])];
}

function sumKnownCost(usage: readonly UsageRecord[]): number | null {
  let total = 0;
  let known = false;
  for (const record of usage) {
    if (record.costUsd != null) {
      total += record.costUsd;
      known = true;
    }
  }
  return known ? Math.round(total * 1e6) / 1e6 : null;
}

function timeMs(value: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Dependency that failed, was canceled, or was itself skipped because of a failure. */
function blockingDependency(
  stage: ProductionStageRecord,
  byKey: ReadonlyMap<string, ProductionStageRecord>,
): string | null {
  for (const key of stage.dependsOn) {
    const dep = byKey.get(key);
    if (!dep) return key;
    if (dep.status === "failed" || dep.status === "canceled") return key;
    if (
      dep.status === "skipped" &&
      dep.output &&
      typeof (dep.output as { blockedBy?: unknown }).blockedBy === "string"
    ) {
      return (dep.output as { blockedBy: string }).blockedBy;
    }
  }
  return null;
}

/**
 * Executes a production plan with persisted state.
 *
 * - Stages run only when every dependency succeeded (or was intentionally
 *   skipped); a stage whose dependency failed is skipped with `blockedBy`.
 * - A stage handler returns `pending` for external work (render queue, slow
 *   provider batches). The stage becomes `waiting`; subsequent `advance()`
 *   calls re-invoke the handler with the persisted output to poll/resume.
 * - Retryable failures go back to `pending` until `maxAttempts`; then the
 *   stage fails and the run fails.
 * - Completed stages are never executed again by `advance()`; `retryStage`
 *   and `regenerateStage` reset only the target stage and its dependents.
 * - A per-run lock prevents concurrent executors; stale locks and stale
 *   running stages are recovered by the next `advance()`.
 */
export class ProductionOrchestrator {
  private readonly now: () => number;
  private readonly lockTtlMs: number;
  private readonly staleStageMs: number;
  private readonly maxSteps: number;
  private readonly invokeCapability?: (
    capabilityId: string,
    context: CapabilityContext,
  ) => Promise<CapabilityResult>;

  constructor(
    private readonly store: ProductionStore,
    private readonly registry: CapabilityRegistry,
    options: ProductionOrchestratorOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
    this.staleStageMs = options.staleStageMs ?? DEFAULT_STALE_STAGE_MS;
    this.maxSteps = Math.max(1, options.maxSteps ?? DEFAULT_MAX_STEPS);
    this.invokeCapability = options.invokeCapability;
  }

  /** Runs ready stages (and polls waiting ones) until none can run or maxSteps. */
  async advance(
    runId: string,
    ownerId = "orchestrator",
    options: { maxSteps?: number } = {},
  ): Promise<AdvanceResult> {
    const initial = await this.store.getRun(runId);
    if (!initial) return this.empty("missing");
    if (isTerminalRunStatus(initial.status)) {
      return {
        status: initial.status,
        executed: [],
        waiting: [],
        failed: [],
        progress: initial.progress,
      };
    }

    const startMs = this.now();
    const startIso = new Date(startMs).toISOString();
    const staleBeforeIso = new Date(startMs - this.lockTtlMs).toISOString();
    const locked = await this.store.tryLockRun(runId, ownerId, startIso, staleBeforeIso);
    if (!locked) {
      const run = await this.store.getRun(runId);
      return {
        status: "locked",
        executed: [],
        waiting: [],
        failed: [],
        progress: run?.progress ?? initial.progress,
      };
    }

    const executed: string[] = [];
    const failed: string[] = [];
    let result: AdvanceResult | null = null;
    try {
      await this.recoverStaleStages(runId, startMs);

      const maxSteps = Math.max(1, options.maxSteps ?? this.maxSteps);
      let steps = 0;

      while (steps < maxSteps) {
        const run = await this.store.getRun(runId);
        if (!run || isTerminalRunStatus(run.status)) break;
        if (run.cancelRequestedAt) break;

        let stages = await this.store.listStages(runId);
        const byKey = new Map(stages.map((stage) => [stage.key, stage]));
        let skipped = false;
        for (const stage of stages) {
          if (stage.status !== "pending") continue;
          const reason = await this.skipReason(run, stage, byKey);
          if (reason) {
            await this.skipStage(stage, reason.reason, reason.blockedBy, startIso);
            skipped = true;
          }
        }
        if (skipped) stages = await this.store.listStages(runId);
        const currentByKey = new Map(stages.map((stage) => [stage.key, stage]));

        const waiting = stages.find((stage) => stage.status === "waiting");
        const ready = stages.find(
          (stage) =>
            stage.status === "pending" &&
            stage.dependsOn.every((key) => {
              const dep = currentByKey.get(key);
              return dep && (dep.status === "succeeded" || dep.status === "skipped");
            }) &&
            !blockingDependency(stage, currentByKey),
        );
        const stage = waiting ?? ready;
        if (!stage) break;

        steps += 1;
        const outcome = await this.runStage(run, stage, stages, startIso);
        if (outcome === "succeeded") {
          executed.push(stage.key);
        } else if (outcome === "failed") {
          executed.push(stage.key);
          failed.push(stage.key);
          break;
        } else if (outcome === "waiting" || outcome === "retry") {
          // External work or a scheduled retry: return to the caller so it can
          // come back later instead of spinning inside one request.
          break;
        }
      }
      result = await this.finalize(runId, startIso, executed, failed);
    } finally {
      await this.store.unlockRun(runId, ownerId).catch(() => {});
    }
    return result ?? { status: "missing", executed, waiting: [], failed, progress: 0 };
  }

  /** Requests cancellation; an active executor observes the flag at its next step. */
  async cancel(
    runId: string,
    ownerId = "orchestrator",
  ): Promise<{ status: ProductionRunStatus | "missing" }> {
    const run = await this.store.getRun(runId);
    if (!run) return { status: "missing" };
    if (isTerminalRunStatus(run.status)) return { status: run.status };
    const nowIso = new Date(this.now()).toISOString();
    if (!run.cancelRequestedAt) {
      await this.store.updateRun(runId, { cancelRequestedAt: nowIso, updatedAt: nowIso });
    }
    const staleBeforeIso = new Date(this.now() - this.lockTtlMs).toISOString();
    const locked = await this.store.tryLockRun(runId, ownerId, nowIso, staleBeforeIso);
    if (!locked) return { status: "running" };
    try {
      await this.cancelOpenStages(runId, nowIso);
      await this.store.updateRun(runId, {
        status: "canceled",
        currentStage: null,
        finishedAt: run.finishedAt ?? nowIso,
        updatedAt: nowIso,
      });
      await this.event(runId, null, "info", "run.canceled", "Production canceled.", {});
      return { status: "canceled" };
    } finally {
      await this.store.unlockRun(runId, ownerId).catch(() => {});
    }
  }

  /** Retries a failed/canceled/skipped stage and its dependents without redoing earlier work. */
  async retryStage(runId: string, stageKey: string): Promise<StageActionResult> {
    return this.resetStage(runId, stageKey, ["failed", "canceled", "skipped"]);
  }

  /** Manual override: re-runs any stage and its dependents from scratch. */
  async regenerateStage(runId: string, stageKey: string): Promise<StageActionResult> {
    return this.resetStage(runId, stageKey, [
      "pending",
      "waiting",
      "succeeded",
      "failed",
      "skipped",
      "canceled",
    ]);
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private empty(status: "missing"): AdvanceResult {
    return { status, executed: [], waiting: [], failed: [], progress: 0 };
  }

  private async event(
    runId: string,
    stageKey: string | null,
    level: "info" | "warn" | "error",
    type: string,
    message: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const createdAt = new Date(this.now()).toISOString();
    await this.store.appendEvent({ runId, stageKey, level, type, message, data, createdAt });
  }

  /**
   * Pre-flight budget check. It sums committed usage (planning + all stage
   * usage records) and asks the capability for its per-invocation estimate.
   * A cost cap blocks whenever the invocation's cost cannot be verified from
   * configured prices, unless the run explicitly allows unknown costs.
   */
  /**
   * Pre-flight budget check. It sums all committed usage (carryover from
   * blueprint/re-plan planning, plan director usage and every stage usage
   * record), reserves prior failed attempts conservatively, and asks the
   * capability for its per-invocation estimate (which for image/voice includes
   * worst-case compatible fallback providers). Unknown costs follow the
   * configured policy: a cost cap blocks unless `allowUnknownCosts` is set.
   */
  private async budgetBlock(
    run: ProductionRunRecord,
    stage: ProductionStageRecord,
    stages: readonly ProductionStageRecord[],
  ): Promise<BudgetViolation | null> {
    const capabilityId = stage.capability;
    if (!capabilityId) return null;
    const budget = run.budget ?? { allowUnknownCosts: false };
    const hasLimits =
      budget.maxCostUsd != null ||
      budget.maxTokens != null ||
      budget.maxImages != null ||
      budget.maxNarrationCharacters != null;
    if (!hasLimits) return null;

    const capability = this.registry.get(capabilityId);
    const stageOutputs = Object.fromEntries(stages.map((item) => [item.key, item.output ?? null]));
    let estimate: CapabilityBudgetEstimate = { costUsd: null };
    try {
      if (capability?.budget) {
        estimate = await capability.budget.estimate({
          run,
          stage,
          workspaceId: run.workspaceId,
          input: stage.input ?? {},
          previousOutput: stage.output ?? null,
          stageOutputs,
        });
      }
    } catch {
      estimate = { costUsd: null };
    }

    const usageRecords = [
      ...(run.budgetCarryover ?? []),
      ...(run.plan?.director.usage ?? []),
      ...stages.flatMap((item) => item.usage ?? []),
    ];

    // Prior failed attempts may have incurred provider cost without returning a
    // usage record. Reserve the same per-invocation estimate for each unbilled
    // attempt so retries cannot bypass the budget.
    const priorAttempts =
      stage.status === "waiting" ? Math.max(0, stage.attempt - 1) : Math.max(0, stage.attempt);
    const reserve = priorAttempts > 0 ? scaleBudgetEstimate(estimate, priorAttempts) : null;
    const combined = combineBudgetEstimates(estimate, reserve);

    const violation = evaluateBudget(budget, usageRecords, combined, {
      subject: `"${capabilityId}"${priorAttempts > 0 ? ` (including ${priorAttempts} retry reservation${priorAttempts === 1 ? "" : "s"})` : ""}`,
    });
    if (violation) return violation;

    if (budget.maxCostUsd != null && budget.allowUnknownCosts) {
      const summary = summarizeBudgetUsage(usageRecords);
      const unknownCommitted = summary.unpricedCount > 0;
      const unknownNext = estimate.costUsd == null;
      if ((unknownCommitted || unknownNext) && stage.status !== "waiting") {
        await this.event(
          run.id,
          stage.key,
          "warn",
          "budget.unknown_cost_allowed",
          `Running "${stage.title}" with unknown provider pricing under maxCostUsd=${budget.maxCostUsd} (allowUnknownCosts is enabled; ${summary.unpricedCount} committed record(s) unpriced).`,
          {
            capability: capabilityId,
            limits: {
              maxCostUsd: budget.maxCostUsd,
              allowUnknownCosts: true,
            },
            used: {
              costUsd: summary.knownCostUsd,
              unpricedRecords: summary.unpricedCount,
              unpricedProviders: summary.unpricedProviders,
              tokens: summary.tokens,
              images: summary.images,
              characters: summary.characters,
            },
            estimate,
            priorAttempts,
            reserve,
          },
        );
      }
    }
    return null;
  }

  private async recoverStaleStages(runId: string, nowMs: number): Promise<void> {
    const nowIso = new Date(nowMs).toISOString();
    const stages = await this.store.listStages(runId);
    for (const stage of stages) {
      if (stage.status !== "running") continue;
      const startedMs = timeMs(stage.startedAt ?? stage.updatedAt);
      if (nowMs - startedMs <= this.staleStageMs) continue;
      if (stage.attempt < stage.maxAttempts) {
        await this.store.updateStage(stage.id, {
          status: "pending",
          startedAt: null,
          finishedAt: null,
          error: "Recovered after an interrupted attempt.",
          errorRetryable: true,
          updatedAt: nowIso,
        });
        await this.event(
          runId,
          stage.key,
          "warn",
          "stage.recovered",
          `Recovered interrupted stage "${stage.title}".`,
          { attempt: stage.attempt },
        );
      } else {
        await this.store.updateStage(stage.id, {
          status: "failed",
          error: stage.error ?? "The attempt was interrupted.",
          finishedAt: nowIso,
          updatedAt: nowIso,
        });
        await this.event(
          runId,
          stage.key,
          "error",
          "stage.failed",
          `Stage "${stage.title}" failed after an interrupted attempt.`,
          { attempt: stage.attempt },
        );
      }
    }
  }

  private async skipReason(
    run: ProductionRunRecord,
    stage: ProductionStageRecord,
    byKey: ReadonlyMap<string, ProductionStageRecord>,
  ): Promise<{ reason: string; blockedBy: string | null } | null> {
    if (stage.condition) {
      const reasons: string[] = [];
      if (stage.condition.briefOption && !run.brief[stage.condition.briefOption]) {
        reasons.push(`brief option "${stage.condition.briefOption}" is disabled`);
      }
      if (stage.condition.capability) {
        const availability = await this.registry.availability(stage.condition.capability, {
          workspaceId: run.workspaceId,
          run,
        });
        if (!availability.available) {
          reasons.push(
            availability.reason ?? `capability "${stage.condition.capability}" is unavailable`,
          );
        }
      }
      if (reasons.length > 0) {
        const blockedBy = blockingDependency(stage, byKey);
        return blockedBy
          ? { reason: reasons.join("; "), blockedBy }
          : { reason: reasons.join("; "), blockedBy: null };
      }
    }
    const blockedBy = blockingDependency(stage, byKey);
    if (blockedBy) {
      return { reason: `Dependency "${blockedBy}" did not succeed.`, blockedBy };
    }
    if (!stage.condition && stage.capability && !stage.required) {
      const availability = await this.registry.availability(stage.capability, {
        workspaceId: run.workspaceId,
        run,
      });
      if (!availability.available) {
        return {
          reason: availability.reason ?? `Capability "${stage.capability}" is unavailable.`,
          blockedBy: null,
        };
      }
    }
    return null;
  }

  private async skipStage(
    stage: ProductionStageRecord,
    reason: string,
    blockedBy: string | null,
    nowIso: string,
  ): Promise<void> {
    await this.store.updateStage(stage.id, {
      status: "skipped",
      output: { reason, ...(blockedBy ? { blockedBy } : {}) },
      error: null,
      errorRetryable: null,
      finishedAt: nowIso,
      updatedAt: nowIso,
    });
    await this.event(
      this.runIdOf(stage),
      stage.key,
      "info",
      "stage.skipped",
      `Skipped "${stage.title}": ${reason}`,
      { reason, ...(blockedBy ? { blockedBy } : {}) },
    );
  }

  private runIdOf(stage: ProductionStageRecord): string {
    return stage.runId;
  }

  private async runStage(
    run: ProductionRunRecord,
    stage: ProductionStageRecord,
    stages: readonly ProductionStageRecord[],
    fallbackIso: string,
  ): Promise<"succeeded" | "failed" | "skipped" | "waiting" | "retry"> {
    const capabilityId = stage.capability;
    if (!capabilityId) {
      return this.failStage(
        run,
        stage,
        "This stage has no capability configured.",
        false,
        fallbackIso,
      );
    }
    const availability = await this.registry.availability(capabilityId, {
      workspaceId: run.workspaceId,
      run,
    });
    if (!availability.available) {
      const reason = availability.reason ?? `Capability "${capabilityId}" is unavailable.`;
      if (stage.required) {
        return this.failStage(run, stage, reason, false, fallbackIso);
      }
      await this.skipStage(stage, reason, null, fallbackIso);
      return "skipped";
    }

    const blocked = await this.budgetBlock(run, stage, stages);
    if (blocked) {
      await this.event(
        run.id,
        stage.key,
        "warn",
        "budget.blocked",
        `Stopped before running "${stage.title}": ${blocked.message}`,
        blocked.details,
      );
      return this.failStage(
        run,
        stage,
        `Budget limit: ${blocked.message}`,
        false,
        new Date(this.now()).toISOString(),
      );
    }

    const isPoll = stage.status === "waiting";
    const startedMs = this.now();
    const nowIso = new Date(startedMs).toISOString();
    const attempt = isPoll ? stage.attempt : stage.attempt + 1;

    if (!isPoll) {
      await this.store.updateStage(stage.id, {
        status: "running",
        attempt,
        startedAt: nowIso,
        finishedAt: null,
        error: null,
        errorRetryable: null,
        updatedAt: nowIso,
      });
      await this.event(
        run.id,
        stage.key,
        "info",
        "stage.started",
        `Started "${stage.title}" (attempt ${attempt}/${stage.maxAttempts}).`,
        { attempt },
      );
    }

    const liveStage: ProductionStageRecord = {
      ...stage,
      status: "running",
      attempt,
      startedAt: isPoll ? (stage.startedAt ?? nowIso) : nowIso,
    };

    try {
      const invocationContext: CapabilityContext = {
        run: { ...run, id: run.id },
        stage: liveStage,
        workspaceId: run.workspaceId,
        projectId: run.projectId,
        input: stage.input ?? {},
        previousOutput: stage.output ?? null,
        stageOutputs: Object.fromEntries(stages.map((s) => [s.key, s.output ?? null])),
        log: async (message, data, level) => {
          await this.event(
            run.id,
            stage.key,
            level ?? "info",
            "capability.log",
            message,
            data ?? {},
          );
        },
      };
      const result = this.invokeCapability
        ? await this.invokeCapability(capabilityId, invocationContext)
        : await this.registry.invoke(capabilityId, invocationContext);

      const finishedMs = this.now();
      const finishedIso = new Date(finishedMs).toISOString();
      const durationMs = Math.max(0, finishedMs - timeMs(liveStage.startedAt));
      const usage = mergeUsage(stage.usage ?? [], result.usage);
      const costUsd = sumKnownCost(usage);
      const provider = result.provider ?? stage.provider;
      const model = result.model ?? stage.model;

      if (isTestProviderOutput(provider, model)) {
        if (!run.brief.allowTestProviders) {
          await this.event(
            run.id,
            stage.key,
            "error",
            "test_provider.blocked",
            `Blocked a test/mock provider result from "${stage.title}" (${provider ?? "unknown"}${model ? ` / ${model}` : ""}): mock output cannot satisfy a production requirement.`,
            { provider, model, capability: capabilityId },
          );
          throw new CapabilityError(
            `Test/mock provider output (${provider ?? "unknown"}${model ? ` / ${model}` : ""}) cannot satisfy a production capability requirement. Connect a production-grade provider and regenerate this stage.`,
            false,
            "test_provider_blocked",
          );
        }
        if (!isPoll) {
          await this.event(
            run.id,
            stage.key,
            "warn",
            "test_provider.allowed",
            `Accepted test/mock provider output from "${stage.title}" (${provider ?? "unknown"}${model ? ` / ${model}` : ""}) because allowTestProviders is explicitly enabled.`,
            { provider, model, capability: capabilityId },
          );
        }
      }

      if (result.status === "succeeded") {
        await this.store.updateStage(stage.id, {
          status: "succeeded",
          output: result.output,
          provider,
          model,
          usage,
          costUsd,
          startedAt: liveStage.startedAt,
          finishedAt: finishedIso,
          durationMs,
          error: null,
          errorRetryable: null,
          updatedAt: finishedIso,
        });
        await this.event(
          run.id,
          stage.key,
          "info",
          "stage.succeeded",
          `Completed "${stage.title}".`,
          {
            durationMs,
          },
        );
        return "succeeded";
      }

      await this.store.updateStage(stage.id, {
        status: "waiting",
        output: result.output,
        provider,
        model,
        usage,
        costUsd,
        startedAt: liveStage.startedAt,
        finishedAt: null,
        durationMs,
        updatedAt: finishedIso,
      });
      // Polling the same external job should not flood the history with
      // identical "waiting" events; log when the state actually changes.
      const previousStatus =
        stage.output && typeof (stage.output as { status?: unknown }).status === "string"
          ? (stage.output as { status: string }).status
          : null;
      const nextStatus =
        typeof (result.output as { status?: unknown }).status === "string"
          ? (result.output as { status: string }).status
          : null;
      if (!isPoll || previousStatus !== nextStatus) {
        await this.event(
          run.id,
          stage.key,
          "info",
          "stage.waiting",
          `Waiting on "${stage.title}"${result.message ? `: ${result.message}` : "."}`,
          {},
        );
      }
      return "waiting";
    } catch (error) {
      const finishedMs = this.now();
      const finishedIso = new Date(finishedMs).toISOString();
      const retryable = error instanceof CapabilityError ? error.retryable : true;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
      const durationMs = Math.max(0, finishedMs - timeMs(liveStage.startedAt));

      if (retryable && attempt < stage.maxAttempts) {
        await this.store.updateStage(stage.id, {
          status: "pending",
          error: message,
          errorRetryable: true,
          startedAt: null,
          finishedAt: null,
          durationMs,
          updatedAt: finishedIso,
        });
        await this.event(
          run.id,
          stage.key,
          "warn",
          "stage.retry_scheduled",
          `Stage "${stage.title}" failed (attempt ${attempt}/${stage.maxAttempts}); retry scheduled: ${message}`,
          { attempt, retryable: true },
        );
        return "retry";
      }

      await this.store.updateStage(stage.id, {
        status: "failed",
        error: message,
        errorRetryable: retryable,
        startedAt: liveStage.startedAt,
        finishedAt: finishedIso,
        durationMs,
        updatedAt: finishedIso,
      });
      await this.event(
        run.id,
        stage.key,
        "error",
        "stage.failed",
        `Stage "${stage.title}" failed: ${message}`,
        { attempt, retryable },
      );
      return "failed";
    }
  }

  private async failStage(
    run: ProductionRunRecord,
    stage: ProductionStageRecord,
    message: string,
    retryable: boolean,
    nowIso: string,
  ): Promise<"failed"> {
    await this.store.updateStage(stage.id, {
      status: "failed",
      error: message.slice(0, 2000),
      errorRetryable: retryable,
      finishedAt: nowIso,
      updatedAt: nowIso,
    });
    await this.event(
      run.id,
      stage.key,
      "error",
      "stage.failed",
      `Stage "${stage.title}" failed: ${message}`,
      { retryable },
    );
    return "failed";
  }

  private async cancelOpenStages(runId: string, nowIso: string): Promise<void> {
    const stages = await this.store.listStages(runId);
    for (const stage of stages) {
      if (stage.status === "pending" || stage.status === "running" || stage.status === "waiting") {
        await this.store.updateStage(stage.id, {
          status: "canceled",
          finishedAt: nowIso,
          updatedAt: nowIso,
        });
        await this.event(
          runId,
          stage.key,
          "info",
          "stage.canceled",
          `Canceled "${stage.title}".`,
          {},
        );
      }
    }
  }

  private async finalize(
    runId: string,
    fallbackIso: string,
    executed: string[],
    failed: string[],
  ): Promise<AdvanceResult> {
    const nowIso = new Date(this.now()).toISOString();
    let stages = await this.store.listStages(runId);
    const run = await this.store.getRun(runId);
    if (!run) {
      return { status: "missing", executed, waiting: [], failed, progress: 0 };
    }
    const waiting = stages.filter((stage) => stage.status === "waiting").map((stage) => stage.key);

    if (run.cancelRequestedAt) {
      await this.cancelOpenStages(runId, nowIso);
      stages = await this.store.listStages(runId);
      const progress = computeProgress(stages);
      await this.store.updateRun(runId, {
        status: "canceled",
        progress,
        currentStage: null,
        finishedAt: run.finishedAt ?? nowIso,
        updatedAt: nowIso,
      });
      await this.event(runId, null, "info", "run.canceled", "Production canceled.", {});
      return { status: "canceled", executed, waiting: [], failed, progress };
    }

    const failedStages = stages.filter((stage) => stage.status === "failed");
    if (failedStages.length > 0) {
      const first = failedStages[0]!;
      const progress = computeProgress(stages);
      await this.store.updateRun(runId, {
        status: "failed",
        progress,
        currentStage: null,
        error: (first.error ?? `Stage "${first.title}" failed.`).slice(0, 2000),
        finishedAt: run.finishedAt ?? nowIso,
        updatedAt: nowIso,
      });
      return {
        status: "failed",
        executed,
        waiting,
        failed: failedStages.map((stage) => stage.key),
        progress,
      };
    }

    if (stages.length > 0 && stages.every((stage) => isTerminalStageStatus(stage.status))) {
      const delivery = stages.find((stage) => stage.type === "delivery");
      const rawDeliverables = delivery?.output?.deliverables;
      const deliverables: Deliverable[] = Array.isArray(rawDeliverables)
        ? (rawDeliverables as Deliverable[])
        : [];
      await this.store.updateRun(runId, {
        status: "awaiting_review",
        progress: 1,
        currentStage: null,
        deliverables,
        error: null,
        finishedAt: run.finishedAt ?? nowIso,
        updatedAt: nowIso,
      });
      await this.event(
        runId,
        null,
        "info",
        "run.awaiting_review",
        "Production finished and is awaiting human review.",
        { deliverables: deliverables.length },
      );
      return { status: "awaiting_review", executed, waiting, failed, progress: 1 };
    }

    const progress = computeProgress(stages);
    const active = stages.find(
      (stage) =>
        stage.status === "running" || stage.status === "waiting" || stage.status === "pending",
    );
    await this.store.updateRun(runId, {
      status: "running",
      progress,
      currentStage: active?.key ?? null,
      error: null,
      startedAt: run.startedAt ?? fallbackIso,
      updatedAt: nowIso,
    });
    return { status: "running", executed, waiting, failed, progress };
  }

  private async resetStage(
    runId: string,
    stageKey: string,
    allowed: readonly StageStatus[],
  ): Promise<StageActionResult> {
    const run = await this.store.getRun(runId);
    if (!run) return { ok: false, reason: "That production no longer exists." };
    const stages = await this.store.listStages(runId);
    const target = stages.find((stage) => stage.key === stageKey);
    if (!target) return { ok: false, reason: "That stage no longer exists." };
    if (!allowed.includes(target.status)) {
      return {
        ok: false,
        reason: `Stage "${stageKey}" can't be reset while it is ${target.status}.`,
      };
    }
    const nowMs = this.now();
    if (run.lockedAt && nowMs - timeMs(run.lockedAt) < this.lockTtlMs) {
      return {
        ok: false,
        reason: "This production is currently running. Try again when it is idle.",
      };
    }

    const affected = new Set<string>([stageKey]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const stage of stages) {
        if (affected.has(stage.key)) continue;
        if (stage.dependsOn.some((dep) => affected.has(dep))) {
          affected.add(stage.key);
          changed = true;
        }
      }
    }
    const nowIso = new Date(nowMs).toISOString();
    for (const stage of stages) {
      if (!affected.has(stage.key)) continue;
      await this.store.updateStage(stage.id, {
        status: "pending",
        attempt: 0,
        error: null,
        errorRetryable: null,
        output: null,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        provider: null,
        model: null,
        usage: [],
        costUsd: null,
        updatedAt: nowIso,
      });
    }
    const delivery = stages.find((stage) => stage.type === "delivery");
    await this.store.updateRun(runId, {
      status: "running",
      error: null,
      finishedAt: null,
      cancelRequestedAt: null,
      currentStage: stageKey,
      deliverables: delivery && affected.has(delivery.key) ? [] : run.deliverables,
      updatedAt: nowIso,
    });
    await this.event(
      runId,
      stageKey,
      "info",
      "stage.regenerated",
      `Stage "${stageKey}" and ${affected.size - 1} dependent stage(s) reset for regeneration.`,
      { stages: [...affected] },
    );
    return { ok: true };
  }
}

/** Unused type guard kept next to the plan type for callers that validate plans. */
export function planStageKeys(plan: ProductionPlan | null | undefined): string[] {
  return plan?.stages.map((stage) => stage.key) ?? [];
}
