import "server-only";

import {
  CapabilityInvocationAdapter,
  evaluateBudget,
  ProductionOrchestrator,
  type AdvanceResult,
  type ProductionBlueprint,
  type ProductionBudget,
  type ProductionRunStatus,
  type UsageRecord,
} from "@imagineer/production";
import type { Database, Json } from "@/lib/supabase/database.types";
import type { DB } from "@/lib/video/service";
import { approveBlueprint, getBlueprintRecord, planBlueprint } from "./blueprints";
import { buildProductionRegistry } from "./capabilities";
import { startProduction } from "./service";
import { SupabaseProductionStore } from "./store";
export { recoverFailedProductionRun } from "./recovery";

export interface WorkerRuntimeOptions {
  workerId: string;
  lockTtlMs?: number;
  staleStageMs?: number;
  maxSteps?: number;
  capabilityTimeoutMs?: number;
}

/**
 * Builds the worker-side runtime: SupabaseProductionStore + the app's
 * CapabilityRegistry + the standard invocation adapter (approval from the
 * run's approved plan, workspace scope, timeouts, audit).
 */
export function makeWorkerRuntime(db: DB, options: WorkerRuntimeOptions) {
  const store = new SupabaseProductionStore(db);
  const registry = buildProductionRegistry(db);
  const adapter = new CapabilityInvocationAdapter(registry, {
    defaultTimeoutMs: options.capabilityTimeoutMs ?? 180_000,
    approveCapability: (capabilityId, context) =>
      context.workspaceId === context.run.workspaceId &&
      (context.run.plan?.capabilities ?? []).includes(capabilityId),
  });
  const orchestrator = new ProductionOrchestrator(store, registry, {
    maxSteps: options.maxSteps ?? 4,
    lockTtlMs: options.lockTtlMs ?? 120_000,
    staleStageMs: options.staleStageMs ?? 180_000,
    invokeCapability: (capabilityId, context) => adapter.invoke(capabilityId, context),
  });
  return { store, registry, adapter, orchestrator };
}

export async function advanceProductionRunAsWorker(
  db: DB,
  runId: string,
  options: WorkerRuntimeOptions,
): Promise<AdvanceResult> {
  const runtime = makeWorkerRuntime(db, options);
  return runtime.orchestrator.advance(runId, options.workerId, { maxSteps: options.maxSteps ?? 4 });
}

/** Active runs eligible to be picked up now (unlocked or stale lock). */
export async function listActiveProductionRunIds(
  db: DB,
  options: { limit: number; staleBeforeIso: string; workspaceIds?: readonly string[] },
): Promise<string[]> {
  if (options.workspaceIds && options.workspaceIds.length === 0) return [];
  let query = db
    .from("production_runs")
    .select("id")
    .in("status", ["planning", "running"])
    .or(`locked_at.is.null,locked_at.lt.${options.staleBeforeIso}`);
  if (options.workspaceIds) query = query.in("workspace_id", [...options.workspaceIds]);
  const { data, error } = await query
    .order("created_at", { ascending: true })
    .limit(Math.max(1, Math.min(200, options.limit)));
  if (error) throw new Error(`Could not list active production runs: ${error.message}`);
  return (data ?? []).map((row) => row.id);
}

export interface ProductionWorkerStatus {
  workerId: string;
  concurrency: number;
  maxSteps: number;
  activeRuns: string[];
  processedRuns: number;
  lastSeenAt: string;
  startedAt: string;
  online: boolean;
}

export interface ProductionWorkersSummary {
  online: ProductionWorkerStatus[];
  onlineCount: number;
  latestSeenAt: string | null;
}

/**
 * Reads aggregate worker status through a membership-checked SECURITY DEFINER
 * RPC. Raw heartbeat rows are not readable by authenticated clients, so active
 * run ids from other workspaces are never exposed. Only aggregate online count
 * and the latest heartbeat are returned.
 */
export async function getProductionWorkers(
  db: DB,
  workspaceId: string,
): Promise<ProductionWorkersSummary> {
  const { data, error } = await db.rpc("get_production_worker_status", {
    p_workspace_id: workspaceId,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return { online: [], onlineCount: 0, latestSeenAt: null };
  }
  const payload = data as Record<string, unknown>;
  const onlineCount = Number(payload.onlineCount ?? 0);
  const latestSeenAt = typeof payload.latestSeenAt === "string" ? payload.latestSeenAt : null;
  return { online: [], onlineCount: Number.isFinite(onlineCount) ? onlineCount : 0, latestSeenAt };
}

export interface WorkerHeartbeatInput {
  workerId: string;
  concurrency: number;
  maxSteps: number;
  activeRuns: string[];
  processedRuns: number;
  version: string;
  stopped?: boolean;
}

/** Writes a heartbeat (service-role worker). */
export async function writeProductionWorkerHeartbeat(
  db: DB,
  input: WorkerHeartbeatInput,
): Promise<void> {
  const now = new Date().toISOString();
  const payload: Database["public"]["Tables"]["production_workers"]["Insert"] = {
    worker_id: input.workerId,
    last_seen_at: now,
    concurrency: input.concurrency,
    max_steps: input.maxSteps,
    active_runs: input.activeRuns as unknown as Json,
    processed_runs: input.processedRuns,
    version: input.version.slice(0, 80),
    stopped_at: input.stopped ? now : null,
  };
  const { data, error } = await db
    .from("production_workers")
    .upsert(payload, { onConflict: "worker_id" })
    .select("worker_id")
    .maybeSingle();
  if (error) {
    throw new Error(`Could not write production worker heartbeat: ${error.message}`);
  }
  void data;
}

export interface ProductionRunStatusSnapshot {
  runId: string;
  workspaceId: string;
  status: ProductionRunStatus;
  progress: number;
  currentStage: string | null;
  updatedAt: string;
  error: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
  retries: number;
  failedStages: Array<{
    key: string;
    title: string;
    error: string | null;
    errorRetryable: boolean | null;
    attempt: number;
  }>;
  stages: Array<{ key: string; status: string; attempt: number; error: string | null }>;
  budget: ProductionBudget;
  totalCostUsd: number | null;
  deliverables: Array<{ kind: string; title: string; renderJobId: string | null }>;
  recentEvents: Array<{
    type: string;
    level: string;
    message: string;
    stageKey: string | null;
    createdAt: string;
  }>;
}

/** Lightweight live status for the UI poller (read-only; never advances). */
export async function getProductionRunStatus(
  db: DB,
  runId: string,
): Promise<ProductionRunStatusSnapshot | null> {
  const store = new SupabaseProductionStore(db);
  const run = await store.getRun(runId);
  if (!run) return null;
  const [stages, eventResult] = await Promise.all([
    store.listStages(runId),
    db
      .from("production_events")
      .select("type, level, message, stage_key, created_at")
      .eq("run_id", runId)
      .order("id", { ascending: false })
      .limit(6),
  ]);
  const knownCosts = [
    run.plan?.director.costUsd ?? null,
    ...stages.map((stage) => stage.costUsd ?? null),
  ].filter((value): value is number => value != null);
  const totalCostUsd = knownCosts.length
    ? Math.round(knownCosts.reduce((sum, value) => sum + value, 0) * 1e6) / 1e6
    : null;
  const failedStages = stages
    .filter((stage) => stage.status === "failed")
    .map((stage) => ({
      key: stage.key,
      title: stage.title,
      error: stage.error,
      errorRetryable: stage.errorRetryable,
      attempt: stage.attempt,
    }));
  return {
    runId,
    workspaceId: run.workspaceId,
    status: run.status,
    progress: run.progress,
    currentStage: run.currentStage,
    updatedAt: run.updatedAt,
    error: run.error,
    lockedBy: run.lockedBy,
    lockedAt: run.lockedAt,
    retries: stages.reduce((sum, stage) => sum + Math.max(0, stage.attempt - 1), 0),
    failedStages,
    stages: stages.map((stage) => ({
      key: stage.key,
      status: stage.status,
      attempt: stage.attempt,
      error: stage.error,
    })),
    budget: run.budget,
    totalCostUsd,
    deliverables: run.deliverables.map((item) => ({
      kind: item.kind,
      title: item.title,
      renderJobId: item.renderJobId ?? null,
    })),
    recentEvents: (eventResult.data ?? []).map((row) => ({
      type: row.type,
      level: row.level,
      message: row.message,
      stageKey: row.stage_key,
      createdAt: row.created_at,
    })),
  };
}

function briefForBlueprint(blueprint: ProductionBlueprint) {
  const stageTypes = new Set(blueprint.stagePlan.map((stage) => stage.type));
  return {
    topic: blueprint.intent.slice(0, 480),
    creativeBrief: [blueprint.intent, blueprint.summary, blueprint.creativeDirection.styleNotes]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 5000),
    platform: blueprint.format.platform,
    aspectRatio: blueprint.format.aspectRatio,
    durationSeconds: blueprint.format.durationSeconds,
    includeImages: stageTypes.has("assets"),
    includeNarration: stageTypes.has("narration"),
    includeResearch: false,
    includeSceneProduction: false,
    autopilot: true,
  };
}

export interface ReplanResult {
  replanned: boolean;
  newRunId?: string;
  newBlueprintId?: string;
  reason: string;
}

/**
 * Bounded automatic re-plan when a blueprint run fails for a non-budget
 * reason: one new blueprint (approved and linked) is created from the original
 * intent plus the failure reason, and a new production run is started. Re-plan
 * chains are not followed (a re-planned run never auto-re-plans again).
 */
export async function replanFailedProductionRun(db: DB, runId: string): Promise<ReplanResult> {
  const store = new SupabaseProductionStore(db);
  const run = await store.getRun(runId);
  if (!run) return { replanned: false, reason: "Run not found." };
  if (run.status !== "failed") return { replanned: false, reason: "Run is not failed." };
  if ((run.error ?? "").startsWith("Budget limit")) {
    return { replanned: false, reason: "Budget failures are not auto-replanned." };
  }
  if (run.replannedFromRunId) {
    return { replanned: false, reason: "Re-planned runs do not auto-replan again." };
  }
  if (!run.blueprintId)
    return { replanned: false, reason: "Run has no blueprint to re-plan from." };
  const oldStages = await store.listStages(runId);
  const oldCommitted: UsageRecord[] = [
    ...(run.budgetCarryover ?? []),
    ...(run.plan?.director.usage ?? []),
    ...oldStages.flatMap((stage) => stage.usage ?? []),
  ];
  // Re-planning is part of the original production budget: do not spend a new
  // planning call when the original run has already exhausted its budget or
  // has unpriced usage under a cost cap that forbids unknown costs.
  const budgetViolation = evaluateBudget(run.budget, oldCommitted, undefined, {
    subject: "re-planning",
  });
  if (budgetViolation) {
    await store
      .appendEvent({
        runId,
        stageKey: oldStages.find((stage) => stage.status === "failed")?.key ?? null,
        level: "warn",
        type: "run.replan_skipped",
        message: `Auto re-plan skipped — budget: ${budgetViolation.message}`.slice(0, 2000),
        data: budgetViolation.details,
        createdAt: new Date().toISOString(),
      })
      .catch(() => {});
    return { replanned: false, reason: `Budget prevents re-planning: ${budgetViolation.message}` };
  }
  const { data: child } = await db
    .from("production_runs")
    .select("id")
    .eq("replanned_from_run_id", runId)
    .limit(1)
    .maybeSingle();
  if (child) return { replanned: false, reason: "A re-planned run already exists." };
  const blueprintRecord = await getBlueprintRecord(db, run.workspaceId, run.blueprintId);
  if (!blueprintRecord) return { replanned: false, reason: "Blueprint not found." };
  if (!run.createdBy)
    return { replanned: false, reason: "Run has no creator to attribute the re-plan to." };

  const failedStages = oldStages.filter((stage) => stage.status === "failed");
  const failureDetail = failedStages
    .map(
      (stage) =>
        `${stage.key} (${stage.capability ?? "no capability"}${stage.provider ? `, ${stage.provider}` : ""})`,
    )
    .join("; ");
  const reason = (run.error ?? "Stage failed.").slice(0, 400);
  const note =
    `\n\nRE-PLAN after runtime failure: the previous production run failed (${reason}` +
    `${failureDetail ? `; failed stage(s): ${failureDetail}` : ""}). ` +
    "Use only available capabilities and compatible alternatives; avoid the failing provider/capability " +
    "where possible and prefer non-failing alternatives. Keep the original intent.";
  const originalIntent = blueprintRecord.blueprint.intent;
  const intent = `${originalIntent.slice(0, Math.max(100, 3000 - note.length - 1))}${note}`.slice(
    0,
    3000,
  );
  const format = blueprintRecord.blueprint.format;

  try {
    const { record: newBlueprint } = await planBlueprint(db, {
      workspaceId: run.workspaceId,
      userId: run.createdBy,
      intent,
      platform: format.platform,
      aspectRatio: format.aspectRatio,
      durationSeconds: format.durationSeconds,
      channelProfileId: blueprintRecord.channelProfileId,
    });
    // Automatic re-plan is a fallback explicitly allowed by the approved
    // original blueprint's execution policy; the new blueprint is marked
    // approved and linked, and the reason is recorded on both runs.
    await approveBlueprint(db, run.workspaceId, newBlueprint.id);
    // The child run carries all prior committed usage (original blueprint/plan/
    // stages) plus the re-plan blueprint planning call; startProduction adds and
    // enforces the child planning usage against the same budget limits.
    const carryover: UsageRecord[] = [...oldCommitted, ...newBlueprint.blueprint.director.usage];
    const started = await startProduction(db, {
      workspaceId: run.workspaceId,
      userId: run.createdBy,
      brief: briefForBlueprint(newBlueprint.blueprint),
      blueprintId: newBlueprint.id,
      budget: run.budget,
      replannedFromRunId: run.id,
      budgetCarryover: carryover,
    });
    await store.appendEvent({
      runId,
      stageKey: failedStages[0]?.key ?? null,
      level: "warn",
      type: "run.replanned",
      message: `Auto re-plan after failure: ${reason}. New production ${started.runId} created from blueprint ${newBlueprint.id}.`,
      data: {
        reason,
        newRunId: started.runId,
        newBlueprintId: newBlueprint.id,
        failedStages: failedStages.map((stage) => ({
          key: stage.key,
          capability: stage.capability,
          provider: stage.provider,
          model: stage.model,
          error: stage.error,
        })),
      },
      createdAt: new Date().toISOString(),
    });
    return {
      replanned: true,
      newRunId: started.runId,
      newBlueprintId: newBlueprint.id,
      reason: `Re-planned after: ${reason}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown re-plan error";
    await store
      .appendEvent({
        runId,
        stageKey: failedStages[0]?.key ?? null,
        level: "error",
        type: "run.replan_failed",
        message: `Auto re-plan failed: ${message}`.slice(0, 2000),
        data: { reason, error: message.slice(0, 1000) },
        createdAt: new Date().toISOString(),
      })
      .catch(() => {});
    return { replanned: false, reason: `Re-plan failed: ${message}` };
  }
}

/** Parsed worker configuration (env-driven). */
export interface ProductionWorkerConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
  supabaseAnonKey: string;
  workerEmail: string | null;
  workerPassword: string | null;
  workerId: string;
  pollIntervalMs: number;
  concurrency: number;
  maxSteps: number;
  lockTtlMs: number;
  staleStageMs: number;
  capabilityTimeoutMs: number;
  shutdownGraceMs: number;
  heartbeatMs: number;
  autoReplan: boolean;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return value === "1" || value.toLowerCase() === "true";
}

function int(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = value === undefined || value === "" ? NaN : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

export function parseProductionWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
): ProductionWorkerConfig {
  const supabaseUrl = env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseAnonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? env.SUPABASE_ANON_KEY;
  if (!supabaseUrl) throw new Error("SUPABASE_URL is required for the production worker.");
  if (!serviceRoleKey) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is required for the production worker.");
  }
  if (!supabaseAnonKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_ANON_KEY is required for the production worker session.");
  }
  const workerId =
    env.PRODUCTION_WORKER_ID && /^[A-Za-z0-9._-]{1,100}$/.test(env.PRODUCTION_WORKER_ID)
      ? env.PRODUCTION_WORKER_ID
      : `production-worker-${process.pid}`;
  return {
    supabaseUrl,
    serviceRoleKey,
    supabaseAnonKey,
    workerEmail: env.PRODUCTION_WORKER_EMAIL ?? null,
    workerPassword: env.PRODUCTION_WORKER_PASSWORD ?? null,
    workerId,
    pollIntervalMs: int(env.PRODUCTION_WORKER_POLL_MS, 2000, 250, 60_000),
    concurrency: int(env.PRODUCTION_WORKER_CONCURRENCY, 2, 1, 10),
    maxSteps: int(env.PRODUCTION_WORKER_MAX_STEPS, 4, 1, 24),
    lockTtlMs: int(env.PRODUCTION_WORKER_LOCK_TTL_MS, 120_000, 5_000, 3_600_000),
    staleStageMs: int(env.PRODUCTION_WORKER_STALE_STAGE_MS, 180_000, 5_000, 3_600_000),
    capabilityTimeoutMs: int(
      env.PRODUCTION_WORKER_CAPABILITY_TIMEOUT_MS,
      180_000,
      5_000,
      3_600_000,
    ),
    shutdownGraceMs: int(env.PRODUCTION_WORKER_SHUTDOWN_GRACE_MS, 15_000, 0, 300_000),
    heartbeatMs: int(env.PRODUCTION_WORKER_HEARTBEAT_MS, 2000, 500, 60_000),
    autoReplan: bool(env.PRODUCTION_WORKER_AUTO_REPLAN, true),
  };
}
