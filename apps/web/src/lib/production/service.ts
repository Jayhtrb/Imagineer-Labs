import "server-only";

import {
  CapabilityError,
  evaluateBudget,
  ProductionOrchestrator,
  productionBriefSchema,
  productionBudgetSchema,
  buildCostObservability,
  summarizeUsage,
  validateBlueprint,
  type AdvanceResult,
  type ChannelProfileRecord,
  type ProductionEventRecord,
  type ProductionRunRecord,
  type ProductionStageRecord,
  type StageActionResult,
  type StageType,
  type UsageRecord,
  type UsageSummary,
} from "@imagineer/production";
import type { Database, Json } from "@/lib/supabase/database.types";
import { cancelRender, createProject, getRenderDownloadUrl, type DB } from "@/lib/video/service";
import { listSkills } from "@/lib/skills/service";
import { listRunAssets } from "./assets";
import { getBlueprintRecord, markBlueprintUsed } from "./blueprints";
import { buildProductionRegistry } from "./capabilities";
import { loadCapabilityCatalogue } from "./catalogue";
import { planProduction, type BlueprintPlanContext } from "./planner";
import { getChannelProfile, resolveChannelProfileForRun } from "./profiles";
import { SupabaseProductionStore } from "./store";

type EventRow = Database["public"]["Tables"]["production_events"]["Row"];
type AssetRow = Database["public"]["Tables"]["production_assets"]["Row"];

export interface ProductionRuntime {
  store: SupabaseProductionStore;
  registry: ReturnType<typeof buildProductionRegistry>;
  orchestrator: ProductionOrchestrator;
}

export function makeProductionRuntime(db: DB): ProductionRuntime {
  const store = new SupabaseProductionStore(db);
  const registry = buildProductionRegistry(db);
  const orchestrator = new ProductionOrchestrator(store, registry, { maxSteps: 4 });
  return { store, registry, orchestrator };
}

export interface StartProductionInput {
  workspaceId: string;
  userId: string;
  brief: Record<string, unknown>;
  /** When set, the production is planned and executed from an approved capability blueprint. */
  blueprintId?: string | null;
  /** Per-run budget limits. Defaults to unlimited. */
  budget?: unknown;
  /** Internal: links an automatically re-planned run to the failed run it replaces. */
  replannedFromRunId?: string | null;
  /** Internal: usage carried into this run's budget (blueprint/re-plan planning, prior run usage). */
  budgetCarryover?: UsageRecord[];
  /**
   * Wave 1.2 hand-off: render a saved Browser Studio version as scene 1 of this
   * production (the Director still plans the script, storyboard, narration and
   * images; the orchestrator executes and mixes the Studio clip with them).
   */
  browserStudio?: {
    projectId: string;
    versionId: string;
    sceneIndexes?: number[];
  } | null;
}

export interface StartProductionResult {
  runId: string;
  projectId: string;
}

/**
 * Plans and persists a new production: resolves the approved channel profile,
 * asks the AI Director for the plan + storyboard (capability discovery
 * included), creates the project, run and stage rows. Execution happens later
 * through `advanceProductionRun` so the work is resumable and observable.
 */
export async function startProduction(
  db: DB,
  input: StartProductionInput,
): Promise<StartProductionResult> {
  const workspaceId = input.workspaceId;
  const raw = input.brief;
  const rawRequestedProfileId =
    typeof raw.channelProfileId === "string" && raw.channelProfileId.length > 0
      ? raw.channelProfileId
      : null;
  const blueprintId =
    typeof input.blueprintId === "string" && input.blueprintId.length > 0
      ? input.blueprintId
      : null;
  let blueprintContext: BlueprintPlanContext | null = null;
  let blueprintRecord: Awaited<ReturnType<typeof getBlueprintRecord>> = null;

  if (blueprintId) {
    blueprintRecord = await getBlueprintRecord(db, workspaceId, blueprintId);
    if (!blueprintRecord) {
      throw new CapabilityError(
        "The capability blueprint was not found.",
        false,
        "blueprint_not_found",
      );
    }
    if (blueprintRecord.status === "archived") {
      throw new CapabilityError(
        "This capability blueprint is archived; re-plan it before creating a production.",
        false,
        "blueprint_archived",
      );
    }
    if (blueprintRecord.status !== "approved" && blueprintRecord.status !== "used") {
      throw new CapabilityError(
        "This capability blueprint has not been approved. Approve the blueprint before creating a production from it.",
        false,
        "blueprint_not_approved",
      );
    }
    const blueprint = blueprintRecord.blueprint;
    const errors = validateBlueprint(blueprint);
    if (errors.length > 0) {
      throw new CapabilityError(
        `The capability blueprint is not valid: ${errors.join(" ")}`,
        false,
        "blueprint_invalid",
      );
    }
    // Re-check availability live: never execute a stale selection.
    const catalogue = await loadCapabilityCatalogue(db, workspaceId);
    const unavailable: string[] = [];
    for (const selection of blueprint.capabilities) {
      const live = catalogue.byId.get(selection.entryId);
      if (!live || !live.availability.available) {
        unavailable.push(`${selection.entryId}: ${live?.availability.reason || "not available"}`);
      }
    }
    for (const stage of blueprint.stagePlan) {
      if (!stage.capability) continue;
      const live = catalogue.byId.get(stage.capability);
      if (!live || !live.availability.available) {
        unavailable.push(`${stage.capability} (stage ${stage.key})`);
      }
    }
    if (unavailable.length > 0) {
      throw new CapabilityError(
        `The blueprint cannot run because capabilities changed: ${[...new Set(unavailable)].join("; ")}. Re-plan the blueprint.`,
        false,
        "blueprint_capabilities_changed",
      );
    }
    const skills = await listSkills(db, workspaceId);
    const skillContext = blueprint.capabilities
      .filter((selection) => selection.type === "skill")
      .map((selection) => {
        const skillId = selection.entryId.startsWith("skill:")
          ? selection.entryId.slice("skill:".length)
          : selection.entryId;
        const skill = skills.find((candidate) => candidate.id === skillId);
        return {
          name: selection.name,
          kind: skill?.kind ?? "skill",
          guidance: skill
            ? JSON.stringify(skill.content).slice(0, 900)
            : "(skill content unavailable)",
        };
      });
    const planningBinding = blueprint.models.find((binding) => binding.role === "planning");
    const imageBinding = blueprint.models.find((binding) => binding.role === "image");
    const voiceBinding = blueprint.models.find((binding) => binding.role === "voice");
    blueprintContext = {
      title: blueprint.title,
      summary: blueprint.summary,
      stagePlan: blueprint.stagePlan,
      fallbacks: blueprint.fallbacks,
      capabilityRoles: blueprint.capabilities
        .filter((selection) => selection.type !== "model")
        .map((selection) => ({
          id: selection.entryId,
          name: selection.name,
          type: selection.type,
          role: selection.role,
        })),
      skills: skillContext,
      missing: blueprint.missingRequirements.map((item) => ({
        name: item.name,
        reason: item.reason || item.unavailableReason,
        alternatives: item.alternatives
          .filter((alternative) => alternative.selected)
          .map((alternative) => alternative.name),
      })),
      creativeDirection: blueprint.creativeDirection,
      planningModel: planningBinding
        ? { provider: planningBinding.provider, model: planningBinding.model }
        : null,
      imageModel: imageBinding
        ? { provider: imageBinding.provider, model: imageBinding.model }
        : null,
      voiceModel: voiceBinding
        ? { provider: voiceBinding.provider, model: voiceBinding.model }
        : null,
    };
  }

  const requestedProfileId =
    rawRequestedProfileId ??
    (blueprintRecord?.channelProfileId && blueprintRecord.channelProfileVersion
      ? blueprintRecord.channelProfileId
      : null);
  const profile = await resolveChannelProfileForRun(db, workspaceId, requestedProfileId);

  const rawPlatform = typeof raw.platform === "string" && raw.platform ? raw.platform : undefined;
  const rawAspect =
    typeof raw.aspectRatio === "string" && raw.aspectRatio ? raw.aspectRatio : undefined;
  const rawDuration =
    typeof raw.durationSeconds === "number" && Number.isFinite(raw.durationSeconds)
      ? Math.round(raw.durationSeconds)
      : undefined;
  const brief = productionBriefSchema.parse({
    ...raw,
    platform:
      rawPlatform ??
      blueprintRecord?.blueprint.format.platform ??
      profile?.content.defaultPlatform ??
      "youtube",
    aspectRatio:
      rawAspect ??
      blueprintRecord?.blueprint.format.aspectRatio ??
      profile?.content.aspectRatio ??
      "16:9",
    durationSeconds:
      rawDuration ??
      blueprintRecord?.blueprint.format.durationSeconds ??
      profile?.content.defaultDurationSeconds ??
      60,
    audience:
      (typeof raw.audience === "string" && raw.audience) || profile?.content.audience || undefined,
    tone: (typeof raw.tone === "string" && raw.tone) || profile?.content.tone || undefined,
    language:
      (typeof raw.language === "string" && raw.language) || profile?.content.language || undefined,
    channelProfileId: profile?.id ?? null,
  });

  const budgetResult = productionBudgetSchema.safeParse(input.budget ?? {});
  if (!budgetResult.success) {
    throw new CapabilityError(
      `Invalid budget configuration: ${budgetResult.error.issues.map((issue) => issue.message).join("; ")}.`,
      false,
      "invalid_budget",
    );
  }
  const budget = budgetResult.data;

  const runtime = makeProductionRuntime(db);
  const capabilities = await runtime.registry.discover({ workspaceId });
  const { plan, storyboard } = await planProduction({
    db,
    workspaceId,
    brief,
    profile,
    capabilities,
    blueprint: blueprintContext,
  });

  // Wave 1.2 Browser Studio hand-off: the Director planned the story, narration
  // and images; pin scene 1 (or the requested scene indexes) to the saved
  // Browser Studio version and route that stage through the browser.studio
  // capability. The StagePlan/Capability ids are kept consistent so the
  // orchestrator approval check and audit trail see the real executor.
  if (input.browserStudio) {
    // Wave 1.3: planning may contain several per-technique scene stages. A
    // hand-off consolidates them into one saved Browser Studio version for the
    // requested scene indexes; the remaining scenes keep image/native render.
    const existingSceneStages = plan.stages.filter(
      (candidate) => candidate.type === "scene_production",
    );
    const renderStage = plan.stages.find((candidate) => candidate.type === "render");
    if (!renderStage) {
      throw new CapabilityError(
        "The Browser Studio hand-off needs a render stage to depend on; the production plan is invalid.",
        false,
        "browser_studio_stage_missing",
      );
    }
    const sceneCount = storyboard.scenes.length;
    const indexes =
      Array.isArray(input.browserStudio.sceneIndexes) && input.browserStudio.sceneIndexes.length > 0
        ? [...new Set(input.browserStudio.sceneIndexes.map((value) => Number(value)))]
            .filter((value) => Number.isInteger(value) && value >= 0 && value < sceneCount)
            .sort((a, b) => a - b)
        : [0];
    if (indexes.length === 0) {
      throw new CapabilityError(
        `The Browser Studio hand-off scene indexes are invalid for a ${sceneCount}-scene storyboard.`,
        false,
        "browser_studio_invalid_scenes",
      );
    }
    const oldSceneKeys = existingSceneStages.map((stage) => stage.key);
    const inheritedDeps = existingSceneStages[0]?.dependsOn ?? [
      "editing",
      ...(plan.stages.some((stage) => stage.type === "assets") ? (["assets"] as StageType[]) : []),
      ...(plan.stages.some((stage) => stage.type === "narration")
        ? (["narration"] as StageType[])
        : []),
    ];
    const handoffStage = {
      key: "scene_production",
      type: "scene_production" as const,
      title: "AI Browser Studio",
      capability: "browser.studio",
      dependsOn: [...inheritedDeps],
      required: true,
      condition: { capability: "browser.studio" },
      maxAttempts: 2,
      input: {
        engine: "browser.studio",
        mode: "scene_clips",
        studioProjectId: input.browserStudio.projectId,
        studioVersionId: input.browserStudio.versionId,
        sceneIndexes: indexes,
        engineIndex: 0,
        engineCount: 1,
        reserveSceneForImages: true,
      },
    };
    const firstOldIndex = plan.stages.findIndex((stage) => stage.type === "scene_production");
    const remainingStages = plan.stages.filter((stage) => stage.type !== "scene_production");
    const insertAt =
      firstOldIndex >= 0
        ? Math.min(firstOldIndex, remainingStages.length)
        : Math.max(
            0,
            remainingStages.findIndex((stage) => stage.type === "render"),
          );
    remainingStages.splice(insertAt, 0, handoffStage as (typeof remainingStages)[number]);
    plan.stages = remainingStages;
    const nextRender = plan.stages.find((stage) => stage.type === "render");
    if (nextRender) {
      nextRender.dependsOn = [
        ...new Set([
          ...nextRender.dependsOn.filter(
            (key) => !oldSceneKeys.includes(key) && key !== "scene_production",
          ),
          "scene_production",
        ]),
      ];
    }
    // Scope image generation to the scenes that are not covered by the hand-off.
    const handoffSet = new Set(indexes);
    const remainingSceneIndexes = Array.from({ length: sceneCount }, (_, index) => index).filter(
      (index) => !handoffSet.has(index),
    );
    const assetsStage = plan.stages.find((stage) => stage.type === "assets");
    if (assetsStage) {
      assetsStage.input = {
        ...assetsStage.input,
        sceneIndexes: remainingSceneIndexes,
      };
    }
    // Keep the storyboard's creative plan truthful about what will actually render.
    storyboard.scenes = storyboard.scenes.map((scene, index) => ({
      ...scene,
      productionTechnique: handoffSet.has(index)
        ? "browser.studio"
        : assetsStage
          ? "image.generate"
          : "motion.2d",
      ...(handoffSet.has(index) ? { studioKind: undefined } : {}),
    }));
    storyboard.requiredCapabilities = [
      ...new Set([
        ...storyboard.requiredCapabilities,
        "browser.studio",
        ...(assetsStage ? ["image.generate"] : []),
      ]),
    ];
    plan.capabilities = [
      ...new Set([
        ...plan.capabilities,
        "browser.studio",
        ...(assetsStage ? ["image.generate"] : []),
      ]),
    ].slice(0, 24);
    plan.director.notes = [
      ...plan.director.notes,
      `Browser Studio hand-off pinned scene(s) ${indexes.map((index) => index + 1).join(", ")} to saved project ${input.browserStudio.projectId} / version ${input.browserStudio.versionId}.`.slice(
        0,
        480,
      ),
      ...(remainingSceneIndexes.length
        ? [
            `Remaining scene(s) ${remainingSceneIndexes.map((index) => index + 1).join(", ")} stay on image/native render; Browser Studio hand-off replaces the scene stages.`,
          ]
        : ["All scenes are covered by the Browser Studio hand-off."]),
    ];
    if (plan.director.notes.length > 20) plan.director.notes = plan.director.notes.slice(-20);
  }

  // Planning is part of the production budget: blueprint planning (carried in)
  // plus this AI Director planning call must already fit the configured limits
  // before any project/run/stage is created. Unknown planning costs follow the
  // same unknown-cost policy as capability invocations.
  const carryoverUsage: UsageRecord[] =
    input.budgetCarryover ?? blueprintRecord?.blueprint.director.usage ?? [];
  const planningViolation = evaluateBudget(
    budget,
    [...carryoverUsage, ...plan.director.usage],
    undefined,
    { subject: "planning (blueprint + AI Director)" },
  );
  if (planningViolation) {
    throw new CapabilityError(
      `Budget limit: ${planningViolation.message}`,
      false,
      "budget_exceeded",
    );
  }

  const projectId = await createProject(db, {
    workspaceId,
    name: plan.title.slice(0, 120),
    description: plan.summary || brief.topic,
  });

  const { data: runRow, error: runError } = await db
    .from("production_runs")
    .insert({
      workspace_id: workspaceId,
      project_id: projectId,
      blueprint_id: blueprintRecord?.id ?? null,
      budget: budget as unknown as Json,
      budget_carryover: carryoverUsage as unknown as Json,
      replanned_from_run_id: input.replannedFromRunId ?? null,
      channel_profile_id: profile?.id ?? null,
      channel_profile_version: profile?.version ?? null,
      title: plan.title.slice(0, 200),
      topic: brief.topic,
      brief: brief as unknown as Json,
      status: "planning",
      plan: plan as unknown as Json,
      storyboard: storyboard as unknown as Json,
      created_by: input.userId,
    })
    .select("id")
    .single();
  if (runError || !runRow) {
    throw new Error(`Could not create the production: ${runError?.message ?? "unknown error"}`);
  }
  const runId = runRow.id;

  const stageRows = plan.stages.map((stage, index) => ({
    run_id: runId,
    workspace_id: workspaceId,
    stage_key: stage.key,
    type: stage.type,
    title: stage.title,
    capability: stage.capability,
    depends_on: stage.dependsOn,
    required: stage.required,
    condition: stage.condition ? (stage.condition as unknown as Json) : null,
    max_attempts: stage.maxAttempts,
    position: index,
    input: stage.input as unknown as Json,
    status: "pending",
  }));
  const { error: stageError } = await db.from("production_stages").insert(stageRows);
  if (stageError) {
    throw new Error(`Could not create the production stages: ${stageError.message}`);
  }

  const now = new Date().toISOString();
  const { error: eventError } = await db.from("production_events").insert([
    {
      run_id: runId,
      workspace_id: workspaceId,
      stage_key: null,
      level: "info",
      type: "run.created",
      message: `Production "${plan.title}" planned with ${plan.stages.length} stages.`,
      data: {
        projectId,
        profileId: profile?.id ?? null,
        profileVersion: profile?.version ?? null,
        stages: plan.stages.map((stage) => stage.key),
        ...(blueprintRecord
          ? { blueprintId: blueprintRecord.id, blueprintTitle: blueprintRecord.blueprint.title }
          : {}),
        ...(input.replannedFromRunId ? { replannedFromRunId: input.replannedFromRunId } : {}),
        budget: {
          maxCostUsd: budget.maxCostUsd ?? null,
          allowUnknownCosts: budget.allowUnknownCosts,
          maxTokens: budget.maxTokens ?? null,
          maxImages: budget.maxImages ?? null,
          maxNarrationCharacters: budget.maxNarrationCharacters ?? null,
        },
        director: {
          mode: plan.director.mode,
          model: plan.director.model,
          llm: plan.director.llm,
        },
      } as unknown as Json,
      created_at: now,
    },
    {
      run_id: runId,
      workspace_id: workspaceId,
      stage_key: null,
      level: "info",
      type: "run.planned",
      message: "AI Director produced the production plan and storyboard.",
      data: {
        usage: plan.director.usage,
        costUsd: plan.director.costUsd,
        notes: plan.director.notes,
      } as unknown as Json,
      created_at: now,
    },
  ]);
  if (eventError) {
    throw new Error(`Could not record the production events: ${eventError.message}`);
  }
  if (blueprintRecord) {
    await markBlueprintUsed(db, workspaceId, blueprintRecord.id, runId);
  }

  return { runId, projectId };
}

/** Runs ready stages (and polls waiting ones) under the user's RLS session. */
export async function advanceProductionRun(
  db: DB,
  runId: string,
  userId: string,
): Promise<AdvanceResult> {
  const runtime = makeProductionRuntime(db);
  return runtime.orchestrator.advance(runId, `user:${userId}`);
}

export async function cancelProductionRun(
  db: DB,
  runId: string,
  userId: string,
): Promise<{ status: string }> {
  const runtime = makeProductionRuntime(db);
  const stages = await runtime.store.listStages(runId);
  const result = await runtime.orchestrator.cancel(runId, `user:${userId}`);
  for (const stage of stages) {
    if (stage.type !== "render") continue;
    const jobId =
      stage.output && typeof stage.output.jobId === "string" ? stage.output.jobId : null;
    if (!jobId) continue;
    try {
      await cancelRender(db, jobId);
    } catch {
      // Best effort: the workflow cancellation still stands.
    }
  }
  return result;
}

export async function retryProductionStage(
  db: DB,
  runId: string,
  stageKey: string,
): Promise<StageActionResult> {
  return makeProductionRuntime(db).orchestrator.retryStage(runId, stageKey);
}

export async function regenerateProductionStage(
  db: DB,
  runId: string,
  stageKey: string,
): Promise<StageActionResult> {
  return makeProductionRuntime(db).orchestrator.regenerateStage(runId, stageKey);
}

export async function listProductionRuns(
  db: DB,
  workspaceId: string,
): Promise<ProductionRunRecord[]> {
  const { data, error } = await db
    .from("production_runs")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`Could not load productions: ${error.message}`);
  const runtime = makeProductionRuntime(db);
  return Promise.all((data ?? []).map(async (row) => runtime.store.getRun(row.id))).then((runs) =>
    runs.filter((run): run is ProductionRunRecord => run !== null),
  );
}

export interface ProductionRunDetail {
  run: ProductionRunRecord;
  stages: ProductionStageRecord[];
  events: ProductionEventRecord[];
  assets: AssetRow[];
  profile: ChannelProfileRecord | null;
  videoUrl: string | null;
  posterUrl: string | null;
  usage: UsageSummary;
  /** Wave 1.4: explicit known/unpriced/estimated-by-stage cost observability. */
  cost: ReturnType<typeof buildCostObservability>;
  totalCostUsd: number | null;
  retries: number;
  totalDurationMs: number;
}

function toEvent(row: EventRow): ProductionEventRecord {
  return {
    runId: row.run_id,
    stageKey: row.stage_key,
    level: row.level as ProductionEventRecord["level"],
    type: row.type,
    message: row.message,
    data: (row.data as Record<string, unknown>) ?? {},
    createdAt: row.created_at,
  };
}

export async function getProductionRunDetail(
  db: DB,
  runId: string,
): Promise<ProductionRunDetail | null> {
  const runtime = makeProductionRuntime(db);
  const run = await runtime.store.getRun(runId);
  if (!run) return null;

  const [stages, assets, profile, eventResult] = await Promise.all([
    runtime.store.listStages(runId),
    listRunAssets(db, runId),
    run.channelProfileId ? getChannelProfile(db, run.channelProfileId) : Promise.resolve(null),
    db
      .from("production_events")
      .select("*")
      .eq("run_id", runId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(500),
  ]);
  const events = (eventResult.data ?? []).map(toEvent);

  const renderStage = stages.find((stage) => stage.type === "render");
  const renderJobId =
    renderStage?.output && typeof renderStage.output.jobId === "string"
      ? renderStage.output.jobId
      : null;
  let videoUrl: string | null = null;
  let posterUrl: string | null = null;
  if (renderJobId) {
    try {
      videoUrl = await getRenderDownloadUrl(db, renderJobId, "mp4");
      posterUrl = await getRenderDownloadUrl(db, renderJobId, "poster");
    } catch {
      videoUrl = null;
      posterUrl = null;
    }
  }

  const allUsage = [...(run.plan?.director.usage ?? []), ...stages.flatMap((stage) => stage.usage)];
  const usage = summarizeUsage(allUsage);
  const knownCosts = [
    run.plan?.director.costUsd ?? null,
    ...stages.map((stage) => stage.costUsd ?? null),
  ].filter((value): value is number => value != null);
  const totalCostUsd = knownCosts.length
    ? Math.round(knownCosts.reduce((sum, value) => sum + value, 0) * 1e6) / 1e6
    : null;
  const cost = buildCostObservability({
    planUsage: run.plan?.director.usage ?? [],
    planLabel: "AI Director planning",
    stages: stages.map((stage) => ({
      key: stage.key,
      title: stage.title,
      usage: stage.usage ?? [],
    })),
  });
  const retries = stages.reduce((sum, stage) => sum + Math.max(0, stage.attempt - 1), 0);
  const totalDurationMs = stages.reduce((sum, stage) => sum + (stage.durationMs ?? 0), 0);

  return {
    run,
    stages,
    events,
    assets,
    profile,
    videoUrl,
    posterUrl,
    usage,
    cost,
    totalCostUsd,
    retries,
    totalDurationMs,
  };
}
