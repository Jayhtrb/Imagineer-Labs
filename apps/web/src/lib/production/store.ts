import "server-only";

import {
  deliverableSchema,
  productionBriefSchema,
  productionBudgetSchema,
  productionPlanSchema,
  stageConditionSchema,
  storyboardSchema,
  usageRecordSchema,
  type ProductionEventRecord,
  type ProductionRunRecord,
  type ProductionRunStatus,
  type ProductionStageRecord,
  type ProductionStore,
  type StageStatus,
  type StageType,
} from "@imagineer/production";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ZodType } from "zod";
import type { Database, Json } from "@/lib/supabase/database.types";

export type ProductionDB = SupabaseClient<Database>;
type RunRow = Database["public"]["Tables"]["production_runs"]["Row"];
type RunUpdate = Database["public"]["Tables"]["production_runs"]["Update"];
type StageRow = Database["public"]["Tables"]["production_stages"]["Row"];
type StageUpdate = Database["public"]["Tables"]["production_stages"]["Update"];

function parseList<T>(value: unknown, schema: ZodType<T>): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const item of value) {
    const parsed = schema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

export function toRun(row: RunRow): ProductionRunRecord {
  const briefResult = productionBriefSchema.safeParse(row.brief);
  const brief = briefResult.success
    ? briefResult.data
    : productionBriefSchema.parse({ topic: row.topic });
  const budgetResult = productionBudgetSchema.safeParse(row.budget);
  const budget = budgetResult.success ? budgetResult.data : productionBudgetSchema.parse({});
  const planResult = row.plan == null ? null : productionPlanSchema.safeParse(row.plan);
  const storyboardResult =
    row.storyboard == null ? null : storyboardSchema.safeParse(row.storyboard);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    blueprintId: row.blueprint_id ?? null,
    budget,
    replannedFromRunId: row.replanned_from_run_id ?? null,
    budgetCarryover: parseList(row.budget_carryover, usageRecordSchema),
    channelProfileId: row.channel_profile_id,
    channelProfileVersion: row.channel_profile_version,
    title: row.title,
    topic: row.topic,
    brief,
    status: row.status as ProductionRunStatus,
    progress: row.progress,
    currentStage: row.current_stage,
    plan: planResult?.success ? planResult.data : null,
    storyboard: storyboardResult?.success ? storyboardResult.data : null,
    deliverables: parseList(row.deliverables, deliverableSchema),
    error: row.error,
    cancelRequestedAt: row.cancel_requested_at,
    lockedBy: row.locked_by,
    lockedAt: row.locked_at,
    createdBy: row.created_by,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toStage(row: StageRow): ProductionStageRecord {
  const conditionResult =
    row.condition == null ? null : stageConditionSchema.safeParse(row.condition);
  return {
    id: row.id,
    runId: row.run_id,
    key: row.stage_key,
    type: row.type as StageType,
    title: row.title,
    capability: row.capability,
    dependsOn: row.depends_on ?? [],
    required: row.required,
    condition: conditionResult?.success ? conditionResult.data : null,
    maxAttempts: row.max_attempts,
    position: row.position,
    status: row.status as StageStatus,
    attempt: row.attempt,
    input: (row.input as Record<string, unknown> | null) ?? {},
    output: (row.output as Record<string, unknown> | null) ?? null,
    error: row.error,
    errorRetryable: row.error_retryable,
    provider: row.provider,
    model: row.model,
    usage: parseList(row.usage, usageRecordSchema),
    costUsd: row.cost_usd == null ? null : Number(row.cost_usd),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function runPatch(patch: Partial<ProductionRunRecord>): RunUpdate {
  const out: RunUpdate = {};
  if (patch.blueprintId !== undefined) out.blueprint_id = patch.blueprintId;
  if (patch.budget !== undefined) out.budget = patch.budget as unknown as Json;
  if (patch.replannedFromRunId !== undefined) out.replanned_from_run_id = patch.replannedFromRunId;
  if (patch.budgetCarryover !== undefined) {
    out.budget_carryover = patch.budgetCarryover as unknown as Json;
  }
  if (patch.status !== undefined) out.status = patch.status;
  if (patch.progress !== undefined) out.progress = patch.progress;
  if (patch.currentStage !== undefined) out.current_stage = patch.currentStage;
  if (patch.plan !== undefined) out.plan = (patch.plan as unknown as Json) ?? null;
  if (patch.storyboard !== undefined)
    out.storyboard = (patch.storyboard as unknown as Json) ?? null;
  if (patch.deliverables !== undefined) out.deliverables = patch.deliverables as unknown as Json;
  if (patch.error !== undefined) out.error = patch.error;
  if (patch.cancelRequestedAt !== undefined) out.cancel_requested_at = patch.cancelRequestedAt;
  if (patch.lockedBy !== undefined) out.locked_by = patch.lockedBy;
  if (patch.lockedAt !== undefined) out.locked_at = patch.lockedAt;
  if (patch.startedAt !== undefined) out.started_at = patch.startedAt;
  if (patch.finishedAt !== undefined) out.finished_at = patch.finishedAt;
  if (patch.updatedAt !== undefined) out.updated_at = patch.updatedAt;
  return out;
}

function stagePatch(patch: Partial<ProductionStageRecord>): StageUpdate {
  const out: StageUpdate = {};
  // Wave 1.4 recovery may replace a failed scene stage with a fallback engine.
  if (patch.capability !== undefined) out.capability = patch.capability;
  if (patch.title !== undefined) out.title = patch.title;
  if (patch.dependsOn !== undefined) out.depends_on = patch.dependsOn;
  if (patch.required !== undefined) out.required = patch.required;
  if (patch.condition !== undefined) out.condition = (patch.condition as unknown as Json) ?? null;
  if (patch.maxAttempts !== undefined) out.max_attempts = patch.maxAttempts;
  if (patch.input !== undefined) out.input = patch.input as unknown as Json;
  if (patch.status !== undefined) out.status = patch.status;
  if (patch.attempt !== undefined) out.attempt = patch.attempt;
  if (patch.output !== undefined) out.output = (patch.output as unknown as Json) ?? null;
  if (patch.error !== undefined) out.error = patch.error;
  if (patch.errorRetryable !== undefined) out.error_retryable = patch.errorRetryable;
  if (patch.provider !== undefined) out.provider = patch.provider;
  if (patch.model !== undefined) out.model = patch.model;
  if (patch.usage !== undefined) out.usage = patch.usage as unknown as Json;
  if (patch.costUsd !== undefined) out.cost_usd = patch.costUsd;
  if (patch.startedAt !== undefined) out.started_at = patch.startedAt;
  if (patch.finishedAt !== undefined) out.finished_at = patch.finishedAt;
  if (patch.durationMs !== undefined) out.duration_ms = patch.durationMs;
  if (patch.updatedAt !== undefined) out.updated_at = patch.updatedAt;
  return out;
}

/** Supabase-backed ProductionStore. Every query runs under the caller's RLS. */
export class SupabaseProductionStore implements ProductionStore {
  private readonly workspaceIds = new Map<string, string>();

  constructor(private readonly db: ProductionDB) {}

  async getRun(runId: string): Promise<ProductionRunRecord | null> {
    const { data, error } = await this.db
      .from("production_runs")
      .select("*")
      .eq("id", runId)
      .maybeSingle();
    if (error) throw new Error(`Could not load production run: ${error.message}`);
    if (!data) return null;
    this.workspaceIds.set(data.id, data.workspace_id);
    return toRun(data);
  }

  async updateRun(runId: string, patch: Partial<ProductionRunRecord>): Promise<void> {
    const { error } = await this.db.from("production_runs").update(runPatch(patch)).eq("id", runId);
    if (error) throw new Error(`Could not update production run: ${error.message}`);
  }

  async listStages(runId: string): Promise<ProductionStageRecord[]> {
    const { data, error } = await this.db
      .from("production_stages")
      .select("*")
      .eq("run_id", runId)
      .order("position", { ascending: true })
      .order("created_at", { ascending: true });
    if (error) throw new Error(`Could not load production stages: ${error.message}`);
    return (data ?? []).map(toStage);
  }

  async updateStage(stageId: string, patch: Partial<ProductionStageRecord>): Promise<void> {
    const { error } = await this.db
      .from("production_stages")
      .update(stagePatch(patch))
      .eq("id", stageId);
    if (error) throw new Error(`Could not update production stage: ${error.message}`);
  }

  async appendEvent(event: ProductionEventRecord): Promise<void> {
    let workspaceId = this.workspaceIds.get(event.runId);
    if (!workspaceId) {
      const run = await this.getRun(event.runId);
      workspaceId = run?.workspaceId;
    }
    if (!workspaceId) return;
    const { error } = await this.db.from("production_events").insert({
      run_id: event.runId,
      workspace_id: workspaceId,
      stage_key: event.stageKey,
      level: event.level,
      type: event.type,
      message: event.message.slice(0, 2000),
      data: event.data as unknown as Json,
      ...(event.createdAt ? { created_at: event.createdAt } : {}),
    });
    if (error) throw new Error(`Could not append production event: ${error.message}`);
  }

  async tryLockRun(
    runId: string,
    ownerId: string,
    nowIso: string,
    staleBeforeIso: string,
  ): Promise<boolean> {
    const { data: current, error: readError } = await this.db
      .from("production_runs")
      .select("locked_at, locked_by")
      .eq("id", runId)
      .maybeSingle();
    if (readError) throw new Error(`Could not read production lock: ${readError.message}`);
    if (!current) return false;
    if (current.locked_at && Date.parse(current.locked_at) >= Date.parse(staleBeforeIso)) {
      return false;
    }
    let query = this.db
      .from("production_runs")
      .update({ locked_by: ownerId, locked_at: nowIso })
      .eq("id", runId);
    query =
      current.locked_at === null
        ? query.is("locked_at", null)
        : query.eq("locked_at", current.locked_at);
    const { data, error } = await query.select("id");
    if (error) throw new Error(`Could not lock production run: ${error.message}`);
    return (data?.length ?? 0) > 0;
  }

  async unlockRun(runId: string, ownerId: string): Promise<void> {
    const { error } = await this.db
      .from("production_runs")
      .update({ locked_by: null, locked_at: null })
      .eq("id", runId)
      .eq("locked_by", ownerId);
    if (error) throw new Error(`Could not unlock production run: ${error.message}`);
  }
}
