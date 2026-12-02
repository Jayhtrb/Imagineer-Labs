import "server-only";

import {
  buildViralityPrompt,
  MockSkillsLLM,
  scoresSchema,
  skillContentSchema,
  viralityFeedbackSchema,
  viralityOutputSchema,
  viralitySystem,
  type PlatformId,
  type Scores,
  type SkillKind,
  type SkillSource,
  type ViralityFeedback,
  type ViralityInput,
  type ViralityTarget,
} from "@imagineer/skills";
import { DirectorError, runStructured } from "@imagineer/director";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Deps as ApiHubDeps } from "@/lib/api-hub/service";
import { buildModelChain, DirectorServiceError } from "@/lib/director/service";
import type { Database, Json } from "@/lib/supabase/database.types";

/**
 * Skill Library & Virality Lab data layer. Uses the caller's Supabase session,
 * so RLS and RPC role checks are the authorization boundary. Generation is
 * always user-initiated: `runReview` is only called from the "Run review"
 * action, never from a background job or server component.
 */

export type DB = SupabaseClient<Database>;
export type Deps = ApiHubDeps;

export class SkillsError extends Error {
  constructor(
    message: string,
    readonly code: "forbidden" | "not_found" | "invalid" | "models" | "unknown",
  ) {
    super(message);
    this.name = "SkillsError";
  }
}

/** Plain JSON copy for jsonb columns (drops undefined; never null). */
const asJson = (value: unknown): NonNullable<Json> =>
  JSON.parse(JSON.stringify(value ?? {})) as NonNullable<Json>;

function fromDbError(error: { code?: string; message?: string } | null): SkillsError {
  switch (error?.code) {
    case "42501":
      return new SkillsError(
        "You don't have permission to do that in this workspace.",
        "forbidden",
      );
    case "P0002":
    case "PGRST116":
      return new SkillsError("That item no longer exists.", "not_found");
    case "23503":
    case "23514":
    case "22023":
    case "22P02":
      return new SkillsError("Some details were not valid.", "invalid");
    default:
      return new SkillsError("Something went wrong. Please try again.", "unknown");
  }
}

function toSkillsError(error: unknown): SkillsError {
  if (error instanceof SkillsError) return error;
  if (error instanceof DirectorError) {
    return new SkillsError(error.message.slice(0, 400), "models");
  }
  if (error instanceof DirectorServiceError) {
    return new SkillsError(error.message, error.code === "conflict" ? "invalid" : error.code);
  }
  if (error instanceof z.ZodError) {
    return new SkillsError(error.issues[0]?.message ?? "Some details were not valid.", "invalid");
  }
  return new SkillsError("Something went wrong. Please try again.", "unknown");
}

function parseContent(value: unknown): Record<string, unknown> {
  const parsed = skillContentSchema.safeParse(value);
  if (!parsed.success)
    throw new SkillsError(
      parsed.error.issues[0]?.message ?? "Content must be a JSON object.",
      "invalid",
    );
  return parsed.data;
}

// ─── Skills ─────────────────────────────────────────────────────────────────

export interface SkillSummary {
  id: string;
  workspaceId: string | null;
  name: string;
  kind: SkillKind;
  description: string | null;
  content: Record<string, unknown>;
  platform: PlatformId | null;
  tags: string[];
  source: SkillSource;
  createdAt: string;
  updatedAt: string;
}

function toSkillSummary(row: {
  id: string;
  workspace_id: string | null;
  name: string;
  kind: SkillKind;
  description: string | null;
  content: Json;
  platform: string | null;
  tags: string[];
  source: SkillSource;
  created_at: string;
  updated_at: string;
}): SkillSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    kind: row.kind,
    description: row.description,
    content: row.content as unknown as Record<string, unknown>,
    platform: row.platform as PlatformId | null,
    tags: row.tags ?? [],
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SKILL_COLUMNS =
  "id, workspace_id, name, kind, description, content, platform, tags, source, created_at, updated_at";

/** Built-in skills (workspace_id null) plus this workspace's own, ordered kind → name. */
export async function listSkills(db: DB, workspaceId: string): Promise<SkillSummary[]> {
  const { data, error } = await db
    .from("skills")
    .select(SKILL_COLUMNS)
    .or(`workspace_id.is.null,workspace_id.eq.${workspaceId}`)
    .order("kind", { ascending: true })
    .order("name", { ascending: true });
  if (error) throw fromDbError(error);
  return (data ?? []).map(toSkillSummary);
}

export interface CreateSkillInput {
  name: string;
  kind: SkillKind;
  description?: string;
  content: Record<string, unknown>;
  platform?: PlatformId | null;
  tags?: string[];
  /** Defaults to "user"; "analysis" is reserved for future guidance imports. */
  source?: SkillSource;
}

/** Inserts a workspace-scoped skill. Built-in rows (workspace_id null) are read-only. */
export async function createSkill(
  db: DB,
  workspaceId: string,
  input: CreateSkillInput,
): Promise<string> {
  const { data, error } = await db
    .from("skills")
    .insert({
      workspace_id: workspaceId,
      name: input.name,
      kind: input.kind,
      description: input.description ?? null,
      content: asJson(parseContent(input.content)),
      platform: input.platform ?? null,
      tags: input.tags ?? [],
      source: input.source ?? "user",
    })
    .select("id")
    .single();
  if (error) throw fromDbError(error);
  return data.id;
}

export async function updateSkill(
  db: DB,
  workspaceId: string,
  id: string,
  input: Partial<CreateSkillInput>,
): Promise<void> {
  const patch: Database["public"]["Tables"]["skills"]["Update"] = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.kind !== undefined) patch.kind = input.kind;
  if (input.description !== undefined) patch.description = input.description || null;
  if (input.content !== undefined) patch.content = asJson(parseContent(input.content));
  if (input.platform !== undefined) patch.platform = input.platform || null;
  if (input.tags !== undefined) patch.tags = input.tags;
  if (input.source !== undefined) patch.source = input.source;
  if (Object.keys(patch).length === 0) return;

  const { data, error } = await db
    .from("skills")
    .update(patch)
    .eq("id", id)
    .eq("workspace_id", workspaceId)
    .select("id");
  if (error) throw fromDbError(error);
  if (!data?.length) throw new SkillsError("That skill can't be edited.", "forbidden");
}

/** Admin-only delete (RLS); built-in skills are never deletable. */
export async function deleteSkill(db: DB, workspaceId: string, id: string): Promise<void> {
  const { data, error } = await db
    .from("skills")
    .delete()
    .eq("id", id)
    .eq("workspace_id", workspaceId)
    .select("id");
  if (error) throw fromDbError(error);
  if (!data?.length) throw new SkillsError("You can't delete that skill.", "forbidden");
}

// ─── Virality Lab ───────────────────────────────────────────────────────────

export interface ReviewSummary {
  id: string;
  targetType: ViralityTarget;
  content: Record<string, unknown>;
  platform: PlatformId | null;
  status: "queued" | "completed" | "failed";
  scores: Scores | null;
  feedback: ViralityFeedback | null;
  model: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

const REVIEW_COLUMNS =
  "id, target_type, content, platform, status, scores, feedback, model, error, created_at, updated_at";

function toReviewSummary(row: {
  id: string;
  target_type: ViralityTarget;
  content: Json;
  platform: string | null;
  status: "queued" | "completed" | "failed";
  scores: Json | null;
  feedback: Json | null;
  model: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}): ReviewSummary {
  const scores = scoresSchema.safeParse(row.scores).data ?? null;
  const feedback = viralityFeedbackSchema.safeParse(row.feedback).data ?? null;
  return {
    id: row.id,
    targetType: row.target_type,
    content: row.content as unknown as Record<string, unknown>,
    platform: row.platform as PlatformId | null,
    status: row.status,
    scores,
    feedback,
    model: row.model,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listReviews(db: DB, workspaceId: string): Promise<ReviewSummary[]> {
  const { data, error } = await db
    .from("virality_reviews")
    .select(REVIEW_COLUMNS)
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw fromDbError(error);
  return (data ?? []).map(toReviewSummary);
}

export async function loadReview(db: DB, id: string): Promise<ReviewSummary | null> {
  const { data, error } = await db
    .from("virality_reviews")
    .select(REVIEW_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) throw fromDbError(error);
  return data ? toReviewSummary(data) : null;
}

/** Admin-only delete (RLS). */
export async function deleteReview(db: DB, id: string): Promise<void> {
  const { data, error } = await db.from("virality_reviews").delete().eq("id", id).select("id");
  if (error) throw fromDbError(error);
  if (!data?.length) throw new SkillsError("You can't delete that review.", "forbidden");
}

/**
 * Runs a virality review: queues a row, scores the content through the model
 * chain (with the offline mock as the fallback slot), then records the result.
 * Always user-initiated — this is never called automatically.
 */
export async function runReview(
  db: DB,
  workspaceId: string,
  input: ViralityInput,
  deps: Deps = {},
): Promise<{ id: string; model: string }> {
  const { data: row, error: insertError } = await db
    .from("virality_reviews")
    .insert({
      workspace_id: workspaceId,
      target_type: input.targetType,
      content: asJson(parseContent(input.content)),
      platform: input.platform ?? null,
      status: "queued",
    })
    .select("id")
    .single();
  if (insertError) throw fromDbError(insertError);

  try {
    const llms = await buildModelChain(db, workspaceId, deps, {
      mock: () => new MockSkillsLLM(),
    });
    const result = await runStructured(llms, {
      task: "virality.review",
      system: viralitySystem,
      prompt: buildViralityPrompt(input, input.platform ?? null),
      schema: viralityOutputSchema,
      maxTokens: 2000,
    });
    const { error: updateError } = await db
      .from("virality_reviews")
      .update({
        scores: asJson(result.value.scores),
        feedback: asJson(result.value.feedback),
        model: result.model,
        status: "completed",
      })
      .eq("id", row.id);
    if (updateError) throw fromDbError(updateError);
    return { id: row.id, model: result.model };
  } catch (error) {
    const safe = error instanceof Error ? error.message.slice(0, 1000) : "Review failed.";
    try {
      await db.from("virality_reviews").update({ status: "failed", error: safe }).eq("id", row.id);
    } catch {
      // Best-effort: recording the failure must not mask the original error.
    }
    throw toSkillsError(error);
  }
}
