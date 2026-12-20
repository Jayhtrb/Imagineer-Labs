import "server-only";

import {
  evaluateBudget,
  productionPlanSchema,
  storyboardSchema,
  type ProductionPlan,
  type RecoveryDecision,
  type StagePlan,
  type Storyboard,
  type UsageRecord,
} from "@imagineer/production";
import type { DB } from "@/lib/video/service";
import type { Json } from "@/lib/supabase/database.types";
import { buildProductionRegistry } from "./capabilities";
import { SupabaseProductionStore } from "./store";

/** Wave 1.4: bounded automatic recovery for failed scene-production stages. */
export const MAX_RECOVERY_ATTEMPTS = 2;

export interface RecoveryResult {
  recovered: boolean;
  reason: string;
  stageKey?: string;
  fallbacks?: Array<{
    sceneIndex: number;
    from: string;
    to: string;
    reason: string;
    selectedBy: string;
  }>;
}

const SCENE_ENGINE_TITLES: Record<string, string> = {
  "browser.studio": "AI Browser Studio",
  "huashu.motion": "Huashu Art Motion",
  "papercraft.scene": "Papercraft Scenes",
  "lineart.animation": "Line Art Animation",
  "hyperframes.render": "HyperFrames Scenes",
};

const STUDIO_KINDS = [
  "stick-figure",
  "kinetic-typography",
  "infographic",
  "whiteboard",
  "two-d-character",
  "svg-canvas",
  "three-scene",
  "cinematic",
] as const;

const HUASHU_GRAMMARS = [
  "y5_kinetic_type",
  "y3_whiteboard",
  "t1_3b1b",
  "t3_finance_chart",
] as const;

function normalizeSceneTechnique(raw: string | undefined | null): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (["motion.2d", "diagram.builder", "native", "motion", "diagram"].includes(value))
    return "motion.2d";
  if (SCENE_ENGINE_TITLES[value]) return value;
  return null;
}

function fallbackPolicyOrder(primary: string): string[] {
  return [
    "huashu.motion",
    "lineart.animation",
    "papercraft.scene",
    "hyperframes.render",
    "browser.studio",
    "motion.2d",
  ].filter((candidate) => candidate !== primary);
}

function grammarForScene(
  studioKind: string | undefined,
  huashuGrammar: string | undefined,
): string {
  if (huashuGrammar && (HUASHU_GRAMMARS as readonly string[]).includes(huashuGrammar))
    return huashuGrammar;
  switch (studioKind) {
    case "whiteboard":
    case "stick-figure":
      return "y3_whiteboard";
    case "infographic":
      return "t1_3b1b";
    case "cinematic":
      return "t1_3b1b";
    default:
      return "y5_kinetic_type";
  }
}

/**
 * Attempts one bounded, targeted recovery for a failed scene-production stage:
 * the AI Director's per-scene fallbackTechnique is used when viable, otherwise
 * a deterministic policy selects the next available technique. Only the failed
 * scene stage and its dependents are reset; completed scene stages, assets,
 * narration and other state are preserved. The decision is persisted in
 * plan.recovery and production events. Never loops indefinitely.
 */
export async function recoverFailedProductionRun(db: DB, runId: string): Promise<RecoveryResult> {
  const store = new SupabaseProductionStore(db);
  const run = await store.getRun(runId);
  if (!run) return { recovered: false, reason: "Run not found." };
  if (run.status !== "failed") return { recovered: false, reason: "Run is not failed." };
  if ((run.error ?? "").startsWith("Budget limit")) {
    return { recovered: false, reason: "Budget failures are not auto-recovered." };
  }
  if (run.cancelRequestedAt) return { recovered: false, reason: "Run was canceled." };
  if (!run.plan || !run.storyboard) {
    return { recovered: false, reason: "Run has no persisted plan/storyboard to recover from." };
  }
  const stages = await store.listStages(runId);
  const failedStage = stages.find(
    (stage) => stage.status === "failed" && stage.type === "scene_production",
  );
  if (!failedStage) {
    return {
      recovered: false,
      reason:
        "No failed scene_production stage with an available technique fallback; failure is reported as-is.",
    };
  }
  const priorRecoveries: RecoveryDecision[] = run.plan.recovery ?? [];
  if (priorRecoveries.length >= MAX_RECOVERY_ATTEMPTS) {
    const reason = `Automatic recovery limit (${MAX_RECOVERY_ATTEMPTS}) reached; no further fallback will be attempted.`;
    await store
      .appendEvent({
        runId,
        stageKey: failedStage.key,
        level: "warn",
        type: "run.recovery_skipped",
        message: `Recovery skipped: ${reason}`,
        data: { failedStage: failedStage.key, cause: failedStage.error ?? run.error ?? null },
        createdAt: new Date().toISOString(),
      })
      .catch(() => {});
    return { recovered: false, reason };
  }

  // Budget preflight before spending on a fallback capability.
  const committed: UsageRecord[] = [
    ...(run.budgetCarryover ?? []),
    ...(run.plan.director.usage ?? []),
    ...stages.flatMap((stage) => stage.usage ?? []),
  ];
  const budgetViolation = evaluateBudget(run.budget, committed, undefined, {
    subject: "automatic recovery",
  });
  if (budgetViolation) {
    const reason = `Budget prevents recovery: ${budgetViolation.message}`;
    await store
      .appendEvent({
        runId,
        stageKey: failedStage.key,
        level: "warn",
        type: "run.recovery_skipped",
        message: `Recovery skipped — ${reason}`.slice(0, 2000),
        data: budgetViolation.details,
        createdAt: new Date().toISOString(),
      })
      .catch(() => {});
    return { recovered: false, reason };
  }

  const failedCapability = failedStage.capability;
  if (!failedCapability || !SCENE_ENGINE_TITLES[failedCapability]) {
    return {
      recovered: false,
      reason: `Failed scene stage "${failedStage.key}" has no fallback-eligible capability (${failedCapability ?? "none"}).`,
    };
  }
  const input = failedStage.input ?? {};
  let sceneIndexes: number[] = Array.isArray(input.sceneIndexes)
    ? [
        ...new Set(
          input.sceneIndexes
            .map((value) => Number(value))
            .filter((value) => Number.isInteger(value)),
        ),
      ]
        .filter((index) => index >= 0 && index < run.storyboard!.scenes.length)
        .sort((a, b) => a - b)
    : [];
  if (sceneIndexes.length === 0) {
    // Fallback for older plans without explicit sceneIndexes: scenes assigned to
    // this engine that are not covered by another scene stage.
    const otherCovered = new Set<number>();
    for (const stage of stages) {
      if (stage.key === failedStage.key || stage.type !== "scene_production") continue;
      if (Array.isArray(stage.input?.sceneIndexes)) {
        for (const value of stage.input.sceneIndexes) {
          const index = Number(value);
          if (Number.isInteger(index)) otherCovered.add(index);
        }
      }
    }
    sceneIndexes = run.storyboard.scenes
      .map((scene, index) => (scene.productionTechnique === failedCapability ? index : -1))
      .filter((index) => index >= 0 && !otherCovered.has(index));
  }
  if (sceneIndexes.length === 0) {
    return {
      recovered: false,
      reason: `Failed stage "${failedStage.key}" has no assigned scenes to replan; failing clearly.`,
    };
  }

  // A technique that already failed in this run is not retried as its own
  // fallback; previously attempted fallbacks are also excluded.
  const blocked = new Set<string>([failedCapability]);
  for (const stage of stages) {
    if (stage.status === "failed" && stage.capability) blocked.add(stage.capability);
  }
  for (const recovery of priorRecoveries) {
    if (recovery.fromCapability) blocked.add(recovery.fromCapability);
    for (const cap of recovery.toCapabilities) blocked.add(cap);
  }

  let registry;
  try {
    registry = buildProductionRegistry(db);
  } catch {
    registry = null;
  }
  const availableIds = new Set<string>();
  if (registry) {
    try {
      const discovered = await registry.discover({ workspaceId: run.workspaceId });
      for (const capability of discovered) {
        if (capability.availability.available) availableIds.add(capability.id);
      }
    } catch {
      // If discovery fails, keep only native + already-approved plan capabilities.
    }
  }
  // Plan-approved capabilities are usable even if discovery was unavailable.
  for (const capabilityId of run.plan.capabilities ?? []) availableIds.add(capabilityId);
  availableIds.add("motion.2d");

  const failReason = (failedStage.error ?? run.error ?? "Scene production stage failed.")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
  const cause = `${failedStage.key} (${failedCapability}${failedStage.provider ? `, ${failedStage.provider}` : ""}): ${failReason}`;

  const choices: Array<{
    sceneIndex: number;
    from: string;
    to: string;
    reason: string;
    selectedBy: "director-fallback" | "orchestrator-policy";
  }> = [];
  for (const sceneIndex of sceneIndexes) {
    const scene = run.storyboard.scenes[sceneIndex]!;
    const primary: string = scene.productionTechnique ?? failedCapability;
    const requested = normalizeSceneTechnique(scene.fallbackTechnique);
    let to: string | null = null;
    let selectedBy: "director-fallback" | "orchestrator-policy" = "orchestrator-policy";
    let reason = "";
    if (
      requested &&
      requested !== "image.generate" &&
      requested !== primary &&
      requested !== failedCapability &&
      availableIds.has(requested) &&
      !blocked.has(requested)
    ) {
      to = requested;
      selectedBy = "director-fallback";
      reason = `Director fallback: ${scene.fallbackReason?.trim() || "chosen by the AI Director at planning time."}`;
    } else {
      const policy = fallbackPolicyOrder(primary).find(
        (candidate) =>
          candidate !== failedCapability && availableIds.has(candidate) && !blocked.has(candidate),
      );
      if (policy) {
        to = policy;
        selectedBy = "orchestrator-policy";
        reason = `Policy fallback: the Director fallback was absent, unavailable, or already failed; selected ${policy} without retrying the failed ${failedCapability} stage.`;
      }
    }
    if (!to) {
      const reasonNoAlt = `No viable fallback technique is available for scene ${sceneIndex + 1} after ${failedCapability} failed (available: ${[...availableIds].join(", ") || "none"}; blocked: ${[...blocked].join(", ")}).`;
      await store
        .appendEvent({
          runId,
          stageKey: failedStage.key,
          level: "error",
          type: "run.recovery_skipped",
          message: reasonNoAlt.slice(0, 2000),
          data: { failedStage: failedStage.key, cause, sceneIndex },
          createdAt: new Date().toISOString(),
        })
        .catch(() => {});
      return { recovered: false, reason: reasonNoAlt };
    }
    choices.push({
      sceneIndex,
      from: primary,
      to,
      reason: reason.slice(0, 300),
      selectedBy,
    });
  }

  // Group affected scenes by chosen fallback technique.
  const groups = new Map<string, typeof choices>();
  for (const choice of choices) {
    const list = groups.get(choice.to) ?? [];
    list.push(choice);
    groups.set(choice.to, list);
  }
  const orderedGroups = [...groups.entries()].sort(
    (a, b) => (a[1][0]?.sceneIndex ?? 0) - (b[1][0]?.sceneIndex ?? 0),
  );

  const nowIso = new Date().toISOString();
  const newStagePlans: StagePlan[] = [];
  const newFallbackStages: Array<{
    plan: StagePlan;
    position: number;
    scenes: number[];
  }> = [];
  let groupIndex = 0;
  for (const [engine, groupChoices] of orderedGroups) {
    const sceneList = groupChoices.map((choice) => choice.sceneIndex);
    if (engine === "motion.2d") {
      // Native composition fallback needs no scene stage; the base composition
      // for these scenes remains from the editing stage.
      continue;
    }
    const key = groupIndex === 0 ? failedStage.key : `${failedStage.key}_r${groupIndex + 1}`;
    const stageInput: Record<string, unknown> = {
      engine,
      mode: "scene_clips",
      sceneIndexes: sceneList,
      engineIndex: 0,
      engineCount: 1,
      reserveSceneForImages: false,
    };
    if (engine === "browser.studio") {
      const kinds: Record<string, string> = {};
      for (const index of sceneList) {
        const scene = run.storyboard.scenes[index]!;
        kinds[String(index)] =
          scene.studioKind && (STUDIO_KINDS as readonly string[]).includes(scene.studioKind)
            ? scene.studioKind
            : "kinetic-typography";
      }
      stageInput.sceneStudioKinds = kinds;
    }
    if (engine === "huashu.motion") {
      const grammars: Record<string, string> = {};
      for (const index of sceneList) {
        const scene = run.storyboard.scenes[index]!;
        grammars[String(index)] = grammarForScene(scene.studioKind, scene.huashuGrammar);
      }
      stageInput.sceneGrammars = grammars;
    }
    const plan: StagePlan = {
      key,
      type: "scene_production",
      title: SCENE_ENGINE_TITLES[engine] ?? `Fallback: ${engine}`,
      capability: engine,
      dependsOn: [...failedStage.dependsOn],
      required: true,
      condition: { capability: engine },
      maxAttempts: 2,
      input: stageInput,
    };
    newStagePlans.push(plan);
    newFallbackStages.push({
      plan,
      position:
        (failedStage.position ?? stages.findIndex((stage) => stage.id === failedStage.id)) +
        groupIndex,
      scenes: sceneList,
    });
    groupIndex += 1;
  }

  // Update the storyboard: scene techniques, kinds/grammars, direction note.
  const fallbackByScene = new Map(choices.map((choice) => [choice.sceneIndex, choice]));
  const nextStoryboardRaw: Storyboard = {
    ...run.storyboard,
    scenes: run.storyboard.scenes.map((scene, index) => {
      const choice = fallbackByScene.get(index);
      if (!choice) return scene;
      const next = { ...scene };
      next.productionTechnique = choice.to;
      delete next.studioKind;
      delete next.huashuGrammar;
      if (choice.to === "browser.studio") {
        const originalKind =
          scene.studioKind && (STUDIO_KINDS as readonly string[]).includes(scene.studioKind)
            ? scene.studioKind
            : "kinetic-typography";
        next.studioKind = originalKind;
      }
      if (choice.to === "huashu.motion") {
        next.huashuGrammar = grammarForScene(scene.studioKind, scene.huashuGrammar);
      }
      if (next.direction) {
        next.direction = {
          ...next.direction,
          visualApproach:
            `${next.direction.visualApproach} (Fallback execution: ${choice.from} → ${choice.to}; ${choice.reason})`.slice(
              0,
              1000,
            ),
        };
      }
      // Remove the failed capability from shot requirements; the fallback
      // stage/capability is recorded in the plan.
      next.shots = next.shots.map((shot) => ({
        ...shot,
        requiredCapabilities: shot.requiredCapabilities.filter(
          (capabilityId) => capabilityId !== choice.from,
        ),
      }));
      return next;
    }),
  };
  const nextStoryboard = storyboardSchema.parse(nextStoryboardRaw);

  // Plan: replace failed stage with fallback stages; update dependents,
  // capabilities and recovery records.
  const fallbackKeys = newStagePlans.map((stage) => stage.key);
  const nextPlanRaw: ProductionPlan = {
    ...run.plan,
    stages: [
      ...run.plan.stages.flatMap((stage) => {
        if (stage.key === failedStage.key) return newStagePlans;
        if (stage.dependsOn.includes(failedStage.key)) {
          return [
            {
              ...stage,
              dependsOn: [
                ...new Set(
                  stage.dependsOn.flatMap((dep) =>
                    dep === failedStage.key ? fallbackKeys : [dep],
                  ),
                ),
              ],
            },
          ];
        }
        return [stage];
      }),
    ],
    capabilities: [
      ...new Set([
        ...(run.plan.capabilities ?? []),
        ...newStagePlans.map((stage) => stage.capability ?? ""),
        "motion.2d",
      ]),
    ].filter(Boolean),
    recovery: [
      ...priorRecoveries,
      {
        at: nowIso,
        stageKey: failedStage.key,
        scenes: sceneIndexes,
        fromCapability: failedCapability,
        toCapabilities: [...new Set(choices.map((choice) => choice.to))],
        cause,
        reason: `Automatic fallback after ${failedCapability} failed; fallback(s) ${[...new Set(choices.map((choice) => choice.to))].join(", ")} selected. Completed stages were preserved; only the failed stage and its dependents are reset.`,
        selectedBy: choices.every((choice) => choice.selectedBy === "director-fallback")
          ? "director-fallback"
          : "orchestrator-policy",
        items: choices.map((choice) => ({
          sceneIndex: choice.sceneIndex,
          from: choice.from,
          to: choice.to,
          fallbackReason: choice.reason,
        })),
      },
    ],
    director: {
      ...run.plan.director,
      notes: [
        ...run.plan.director.notes,
        `Recovery: ${failedCapability} failed for scene(s) ${sceneIndexes.map((index) => index + 1).join(", ")}; fallback → ${[...new Set(choices.map((choice) => choice.to))].join(", ")} (${choices[0]!.selectedBy}).`,
      ].slice(-20),
    },
  };
  const nextPlan = productionPlanSchema.parse(nextPlanRaw);

  // DB mutations: only the failed stage and its dependents are reset. Succeeded
  // scene stages/assets/narration remain untouched.
  const affected = new Set<string>([failedStage.key]);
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
  const dependentKeys = [...affected].filter((key) => key !== failedStage.key);
  for (const stage of stages) {
    if (!dependentKeys.includes(stage.key)) continue;
    await store.updateStage(stage.id, {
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

  const firstFallback = newFallbackStages[0];
  if (firstFallback) {
    await store.updateStage(failedStage.id, {
      capability: firstFallback.plan.capability,
      title: firstFallback.plan.title,
      dependsOn: firstFallback.plan.dependsOn,
      required: firstFallback.plan.required,
      condition: firstFallback.plan.condition ?? null,
      maxAttempts: firstFallback.plan.maxAttempts,
      input: firstFallback.plan.input,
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
  } else {
    // All affected scenes fell back to native composition; remove the stage row.
    const { error } = await db.from("production_stages").delete().eq("id", failedStage.id);
    if (error) throw new Error(`Could not remove failed scene stage: ${error.message}`);
  }
  for (let i = 1; i < newFallbackStages.length; i += 1) {
    const fallback = newFallbackStages[i]!;
    const { error } = await db.from("production_stages").insert({
      run_id: runId,
      workspace_id: run.workspaceId,
      stage_key: fallback.plan.key,
      type: fallback.plan.type,
      title: fallback.plan.title,
      capability: fallback.plan.capability,
      depends_on: fallback.plan.dependsOn,
      required: fallback.plan.required,
      condition: (fallback.plan.condition ?? null) as unknown as Json,
      max_attempts: fallback.plan.maxAttempts,
      position: fallback.position,
      status: "pending",
      attempt: 0,
      input: fallback.plan.input as unknown as Json,
    });
    if (error) throw new Error(`Could not create fallback scene stage: ${error.message}`);
  }

  const delivery = stages.find((stage) => stage.type === "delivery");
  await store.updateRun(runId, {
    status: "running",
    plan: nextPlan,
    storyboard: nextStoryboard,
    error: null,
    finishedAt: null,
    lockedBy: null,
    lockedAt: null,
    currentStage: newFallbackStages[0]?.plan.key ?? "render",
    deliverables: delivery && affected.has(delivery.key) ? [] : run.deliverables,
    updatedAt: nowIso,
  });

  await store
    .appendEvent({
      runId,
      stageKey: failedStage.key,
      level: "warn",
      type: "run.recovery_started",
      message:
        `Recovery: ${failedCapability} failed for scene(s) ${sceneIndexes.map((index) => index + 1).join(", ")} → ${[...new Set(choices.map((choice) => choice.to))].join(", ")} (${choices[0]!.selectedBy}). Completed stages preserved; reset ${dependentKeys.join(", ") || "only the failed stage"}.`.slice(
          0,
          2000,
        ),
      data: {
        cause,
        from: failedCapability,
        to: [...new Set(choices.map((choice) => choice.to))],
        scenes: sceneIndexes,
        items: choices,
        fallbackStages: fallbackKeys,
        resetStages: dependentKeys,
        recoveryNumber: priorRecoveries.length + 1,
      },
      createdAt: nowIso,
    })
    .catch(() => {});

  return {
    recovered: true,
    reason: `Fallback selected: ${[...new Set(choices.map((choice) => choice.to))].join(", ")}.`,
    stageKey: failedStage.key,
    fallbacks: choices,
  };
}
