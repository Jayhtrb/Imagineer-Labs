import "server-only";

import {
  assertComposition,
  createBlankComposition,
  createDemoComposition,
  getCompositionDuration,
  parseComposition,
  resizeComposition,
  retimeComposition,
  setSceneDurations,
  type Composition,
} from "@imagineer/video-core";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

/**
 * Video engine data-access layer. Uses the caller's Supabase session, so RLS
 * and RPC role checks are the authorization boundary. Compositions are always
 * validated with @imagineer/video-core before they are stored.
 */

export type DB = SupabaseClient<Database>;
export const RENDERS_BUCKET = "renders";

export class VideoError extends Error {
  constructor(
    message: string,
    readonly code: "forbidden" | "not_found" | "invalid" | "limit" | "unknown",
    readonly details?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = "VideoError";
  }
}

function fromDbError(error: { code?: string } | null): VideoError {
  switch (error?.code) {
    case "42501":
      return new VideoError("You don't have permission to do that in this workspace.", "forbidden");
    case "P0002":
    case "PGRST116":
      return new VideoError("That item no longer exists.", "not_found");
    case "54000":
      return new VideoError(
        "This workspace already has 3 renders in progress. Wait for one to finish.",
        "limit",
      );
    case "23503":
    case "23514":
    case "22023":
      return new VideoError("Some details were not valid.", "invalid");
    default:
      return new VideoError("Something went wrong. Please try again.", "unknown");
  }
}

/** Denormalised columns the database checks and lists use. */
export function compositionColumns(c: Composition) {
  return {
    name: c.name,
    spec: c as unknown as Database["public"]["Tables"]["video_compositions"]["Insert"]["spec"],
    schema_version: c.schemaVersion,
    width: c.width,
    height: c.height,
    fps: c.fps,
    duration_in_frames: getCompositionDuration(c),
  };
}

function validated(input: unknown): Composition {
  const result = parseComposition(input);
  if (!result.success) {
    throw new VideoError("The composition has errors.", "invalid", result.errors);
  }
  if (JSON.stringify(result.composition).length > 2_000_000) {
    throw new VideoError("The composition is too large (2 MB max).", "invalid");
  }
  return result.composition;
}

// ─── Projects ──────────────────────────────────────────────────────────────

export interface ProjectSummary {
  id: string;
  name: string;
  description: string | null;
  status: string;
  updatedAt: string;
  compositionCount: number;
}

export async function listProjects(db: DB, workspaceId: string): Promise<ProjectSummary[]> {
  const { data, error } = await db
    .from("projects")
    .select("id, name, description, status, updated_at, video_compositions(count)")
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false })
    .limit(100);
  if (error) throw fromDbError(error);
  return data.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    status: p.status,
    updatedAt: p.updated_at,
    compositionCount: (p.video_compositions as unknown as { count: number }[])[0]?.count ?? 0,
  }));
}

export async function getProject(db: DB, projectId: string) {
  const { data, error } = await db
    .from("projects")
    .select("id, workspace_id, name, description, status, updated_at")
    .eq("id", projectId)
    .maybeSingle();
  if (error) throw fromDbError(error);
  return data;
}

export async function createProject(
  db: DB,
  input: { workspaceId: string; name: string; description?: string },
): Promise<string> {
  const { data, error } = await db
    .from("projects")
    .insert({
      workspace_id: input.workspaceId,
      name: input.name,
      description: input.description ?? null,
      status: "active",
    })
    .select("id")
    .single();
  if (error) throw fromDbError(error);
  return data.id;
}

// ─── Compositions ──────────────────────────────────────────────────────────

export interface CompositionSummary {
  id: string;
  projectId: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  updatedAt: string;
}

const SUMMARY_COLUMNS = "id, project_id, name, width, height, fps, duration_in_frames, updated_at";

function toSummary(row: {
  id: string;
  project_id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  duration_in_frames: number;
  updated_at: string;
}): CompositionSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    width: row.width,
    height: row.height,
    fps: row.fps,
    durationInFrames: row.duration_in_frames,
    updatedAt: row.updated_at,
  };
}

export async function listCompositions(
  db: DB,
  projectId: string,
): Promise<(CompositionSummary & { spec: unknown })[]> {
  const { data, error } = await db
    .from("video_compositions")
    .select(`${SUMMARY_COLUMNS}, spec`)
    .eq("project_id", projectId)
    .order("updated_at", { ascending: false })
    .limit(100);
  if (error) throw fromDbError(error);
  return data.map((row) => ({ ...toSummary(row), spec: row.spec }));
}

export interface CompositionRecord extends CompositionSummary {
  workspaceId: string;
  composition: Composition | null;
  /** Present when the stored spec no longer validates (e.g. after a schema change). */
  specErrors: { path: string; message: string }[] | null;
  rawSpec: unknown;
}

export async function getComposition(
  db: DB,
  compositionId: string,
): Promise<CompositionRecord | null> {
  const { data, error } = await db
    .from("video_compositions")
    .select(`${SUMMARY_COLUMNS}, workspace_id, spec`)
    .eq("id", compositionId)
    .maybeSingle();
  if (error) throw fromDbError(error);
  if (!data) return null;
  const parsed = parseComposition(data.spec);
  return {
    ...toSummary(data),
    workspaceId: data.workspace_id,
    composition: parsed.success ? parsed.composition : null,
    specErrors: parsed.success ? null : parsed.errors,
    rawSpec: data.spec,
  };
}

export function buildTemplate(
  template: "demo" | "blank",
  name: string,
  width: number,
  height: number,
  fps: number,
) {
  const input =
    template === "demo"
      ? { ...createDemoComposition({ width, height, fps }), name }
      : createBlankComposition(name, width, height, fps);
  return validated(input);
}

export async function createComposition(
  db: DB,
  input: {
    workspaceId: string;
    projectId: string;
    name: string;
    template: "demo" | "blank";
    width: number;
    height: number;
    fps: number;
  },
): Promise<string> {
  const composition = buildTemplate(
    input.template,
    input.name,
    input.width,
    input.height,
    input.fps,
  );
  const { data, error } = await db
    .from("video_compositions")
    .insert({
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      ...compositionColumns(composition),
    })
    .select("id")
    .single();
  if (error) throw fromDbError(error);
  return data.id;
}

/** Creates a composition from an already-built spec (validated here), e.g. from the AI Director. */
export async function createCompositionFromSpec(
  db: DB,
  input: { workspaceId: string; projectId: string; spec: unknown },
): Promise<string> {
  const composition = validated(input.spec);
  const { data, error } = await db
    .from("video_compositions")
    .insert({
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      ...compositionColumns(composition),
    })
    .select("id")
    .single();
  if (error) throw fromDbError(error);
  return data.id;
}

async function saveComposition(
  db: DB,
  compositionId: string,
  composition: Composition,
): Promise<void> {
  const { data, error } = await db
    .from("video_compositions")
    .update(compositionColumns(composition))
    .eq("id", compositionId)
    .select("id");
  if (error) throw fromDbError(error);
  if (!data?.length)
    throw new VideoError("You can't edit that composition, or it no longer exists.", "forbidden");
}

/** Replaces the whole spec (JSON editor). */
export async function updateCompositionSpec(
  db: DB,
  compositionId: string,
  specJson: string,
): Promise<Composition> {
  let input: unknown;
  try {
    input = JSON.parse(specJson);
  } catch (e) {
    throw new VideoError(`That isn't valid JSON: ${(e as Error).message}`, "invalid");
  }
  const composition = validated(input);
  await saveComposition(db, compositionId, composition);
  return composition;
}

/** Applies resolution / frame-rate / duration changes through structural transforms. */
export async function updateCompositionSettings(
  db: DB,
  input: {
    compositionId: string;
    name: string;
    width: number;
    height: number;
    fps: number;
    sceneSeconds: Record<string, number>;
  },
): Promise<Composition> {
  const record = await getComposition(db, input.compositionId);
  if (!record) throw new VideoError("That composition no longer exists.", "not_found");
  if (!record.composition)
    throw new VideoError("Fix the composition's errors in the JSON editor first.", "invalid");

  let next = setSceneDurations(record.composition, input.sceneSeconds);
  next = retimeComposition(next, input.fps);
  next = resizeComposition(next, input.width, input.height);
  const composition = validated({ ...next, name: input.name });
  await saveComposition(db, input.compositionId, composition);
  return composition;
}

export async function deleteComposition(db: DB, compositionId: string): Promise<void> {
  const { data, error } = await db
    .from("video_compositions")
    .delete()
    .eq("id", compositionId)
    .select("id");
  if (error) throw fromDbError(error);
  if (!data?.length) throw new VideoError("You can't delete that composition.", "forbidden");
}

// ─── Renders ───────────────────────────────────────────────────────────────

export type RenderStatus = Database["public"]["Enums"]["render_job_status"];

export interface RenderJobSummary {
  id: string;
  compositionId: string | null;
  compositionName: string;
  status: RenderStatus;
  progress: number;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  outputBytes: number | null;
  renderMs: number | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  hasOutput: boolean;
}

const JOB_COLUMNS =
  "id, composition_id, composition_name, status, progress, width, height, fps, duration_in_frames, output_path, output_bytes, render_ms, error, created_at, finished_at";

export async function listRenderJobs(
  db: DB,
  filter: { workspaceId: string; compositionId?: string },
  limit = 50,
): Promise<RenderJobSummary[]> {
  let query = db.from("render_jobs").select(JOB_COLUMNS).eq("workspace_id", filter.workspaceId);
  if (filter.compositionId) query = query.eq("composition_id", filter.compositionId);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(limit);
  if (error) throw fromDbError(error);
  return data.map((j) => ({
    id: j.id,
    compositionId: j.composition_id,
    compositionName: j.composition_name,
    status: j.status,
    progress: j.progress,
    width: j.width,
    height: j.height,
    fps: j.fps,
    durationInFrames: j.duration_in_frames,
    outputBytes: j.output_bytes,
    renderMs: j.render_ms,
    error: j.error,
    createdAt: j.created_at,
    finishedAt: j.finished_at,
    hasOutput: Boolean(j.output_path),
  }));
}

export async function requestRender(db: DB, compositionId: string): Promise<string> {
  const record = await getComposition(db, compositionId);
  if (!record) throw new VideoError("That composition no longer exists.", "not_found");
  if (!record.composition)
    throw new VideoError("Fix the composition's errors before rendering.", "invalid");
  const { data, error } = await db.rpc("request_render_job", { p_composition_id: compositionId });
  if (error) throw fromDbError(error);
  return data;
}

export async function cancelRender(db: DB, jobId: string): Promise<boolean> {
  const { data, error } = await db.rpc("cancel_render_job", { p_job_id: jobId });
  if (error) throw fromDbError(error);
  return data;
}

export const DOWNLOAD_KINDS = { mp4: "mp4", poster: "png", subtitles: "vtt" } as const;
export type DownloadKind = keyof typeof DOWNLOAD_KINDS;

/**
 * Short-lived signed URL for a render output. The job lookup and the storage
 * read both run under the user's session (RLS), so only members get a URL.
 */
export async function getRenderDownloadUrl(
  db: DB,
  jobId: string,
  kind: DownloadKind,
): Promise<string | null> {
  const { data: job, error } = await db
    .from("render_jobs")
    .select("output_path, composition_name, status")
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw fromDbError(error);
  if (!job?.output_path || job.status !== "succeeded") return null;

  const path = job.output_path.replace(/\.mp4$/, `.${DOWNLOAD_KINDS[kind]}`);
  const filename = `${job.composition_name.replace(/[^\w .-]+/g, "").trim() || "render"}.${DOWNLOAD_KINDS[kind]}`;
  const { data, error: signError } = await db.storage
    .from(RENDERS_BUCKET)
    .createSignedUrl(path, 60, kind === "poster" ? undefined : { download: filename });
  if (signError || !data) return null;
  return data.signedUrl;
}

export { assertComposition };
