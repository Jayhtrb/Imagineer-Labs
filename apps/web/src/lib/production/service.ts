import "server-only";

import {
  ProductionOrchestrator,
  productionBriefSchema,
  summarizeUsage,
  type AdvanceResult,
  type ChannelProfileRecord,
  type ProductionEventRecord,
  type ProductionRunRecord,
  type ProductionStageRecord,
  type StageActionResult,
  type UsageSummary,
} from "@imagineer/production";
import type { Database, Json } from "@/lib/supabase/database.types";
import { cancelRender, createProject, getRenderDownloadUrl, type DB } from "@/lib/video/service";
import { listRunAssets } from "./assets";
import { buildProductionRegistry } from "./capabilities";
import { planProduction } from "./planner";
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
  const requestedProfileId =
    typeof raw.channelProfileId === "string" && raw.channelProfileId.length > 0
      ? raw.channelProfileId
      : null;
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
    platform: rawPlatform ?? profile?.content.defaultPlatform ?? "youtube",
    aspectRatio: rawAspect ?? profile?.content.aspectRatio ?? "16:9",
    durationSeconds: rawDuration ?? profile?.content.defaultDurationSeconds ?? 60,
    audience:
      (typeof raw.audience === "string" && raw.audience) || profile?.content.audience || undefined,
    tone: (typeof raw.tone === "string" && raw.tone) || profile?.content.tone || undefined,
    language:
      (typeof raw.language === "string" && raw.language) || profile?.content.language || undefined,
    channelProfileId: profile?.id ?? null,
  });

  const runtime = makeProductionRuntime(db);
  const capabilities = await runtime.registry.discover({ workspaceId });
  const { plan, storyboard } = await planProduction({
    db,
    workspaceId,
    brief,
    profile,
    capabilities,
  });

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
    totalCostUsd,
    retries,
    totalDurationMs,
  };
}
