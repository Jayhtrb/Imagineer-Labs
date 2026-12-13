import "server-only";

import {
  analysisOutputSchema,
  buildPrompt,
  guidanceSchema,
  insightsSchema,
  MockAnalyzerLLM,
  probeSchema,
  systemPrompt,
  type Guidance,
  type Insights,
  type Probe,
} from "@imagineer/analyzer";
import { runStructured } from "@imagineer/director";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildModelChain, type Deps } from "@/lib/director/service";
import type { Database, Json } from "@/lib/supabase/database.types";

/**
 * Video Analyzer data-access layer. Runs under the caller's session, so RLS is
 * the authorization boundary. Reference videos are private objects in the
 * `references` bucket; the render worker probes them through service-role RPCs,
 * then this layer runs the user-initiated LLM analysis.
 */

export type DB = SupabaseClient<Database>;
export const REFERENCES_BUCKET = "references";

export type ReferenceStatus = Database["public"]["Enums"]["reference_video_status"];

export class AnalyzerError extends Error {
  constructor(
    message: string,
    readonly code: "forbidden" | "not_found" | "invalid" | "not_ready" | "unknown",
  ) {
    super(message);
    this.name = "AnalyzerError";
  }
}

function fromDbError(error: { code?: string; message?: string } | null): AnalyzerError {
  switch (error?.code) {
    case "42501":
      return new AnalyzerError(
        "You don't have permission to do that in this workspace.",
        "forbidden",
      );
    case "P0002":
    case "PGRST116":
      return new AnalyzerError("That reference video no longer exists.", "not_found");
    case "23503":
    case "23514":
    case "22023":
      return new AnalyzerError("Some details were not valid.", "invalid");
    default:
      return new AnalyzerError("Something went wrong. Please try again.", "unknown");
  }
}

const MIME_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
};

function extForMime(mimeType: string): string {
  return MIME_EXT[mimeType] ?? "mp4";
}

// ─── Reads ──────────────────────────────────────────────────────────────────

export interface ReferenceVideoSummary {
  id: string;
  name: string;
  status: ReferenceStatus;
  durationSeconds: number | null;
  createdAt: string;
  projectName: string | null;
}

export async function listReferenceVideos(
  db: DB,
  workspaceId: string,
): Promise<ReferenceVideoSummary[]> {
  const { data, error } = await db
    .from("reference_videos")
    .select("id, name, status, duration_seconds, created_at, projects(name)")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw fromDbError(error);
  return (data ?? []).map((v) => ({
    id: v.id,
    name: v.name,
    status: v.status,
    durationSeconds: v.duration_seconds,
    createdAt: v.created_at,
    projectName: (v.projects as unknown as { name: string } | null)?.name ?? null,
  }));
}

export interface LoadedReferenceVideo {
  id: string;
  workspaceId: string;
  projectId: string | null;
  projectName: string | null;
  name: string;
  description: string | null;
  mimeType: string;
  sizeBytes: number;
  status: ReferenceStatus;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  probe: Probe | null;
  insights: Insights | null;
  guidance: Guidance | null;
  keyframes: Json | null;
  vision: Json | null;
  visionModel: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Full row, parsed into typed shapes, safe for rendering (no secrets). */
export async function loadReferenceVideo(
  db: DB,
  videoId: string,
): Promise<LoadedReferenceVideo | null> {
  const { data, error } = await db
    .from("reference_videos")
    .select("*, projects(name)")
    .eq("id", videoId)
    .maybeSingle();
  if (error) throw fromDbError(error);
  if (!data) return null;
  return {
    id: data.id,
    workspaceId: data.workspace_id,
    projectId: data.project_id,
    projectName: (data.projects as unknown as { name: string } | null)?.name ?? null,
    name: data.name,
    description: data.description,
    mimeType: data.mime_type,
    sizeBytes: data.size_bytes,
    status: data.status,
    durationSeconds: data.duration_seconds,
    width: data.width,
    height: data.height,
    fps: data.fps,
    probe: probeSchema.safeParse(data.probe).data ?? null,
    insights: insightsSchema.safeParse(data.insights).data ?? null,
    guidance: guidanceSchema.safeParse(data.guidance).data ?? null,
    keyframes: data.keyframes,
    vision: data.vision,
    visionModel: data.vision_model,
    error: data.error,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
}

// ─── Mutations ──────────────────────────────────────────────────────────────

export interface CreateUploadInput {
  name: string;
  description?: string | null;
  mimeType: string;
  sizeBytes: number;
  projectId?: string | null;
}

/**
 * Creates the reference-video row and returns a signed upload URL for the
 * exact path the row (and the storage INSERT policy) expects.
 */
export async function createReferenceUpload(
  db: DB,
  workspaceId: string,
  input: CreateUploadInput,
): Promise<{ id: string; uploadUrl: string }> {
  const id = crypto.randomUUID();
  const storagePath = `${workspaceId}/${id}.${extForMime(input.mimeType)}`;
  const { error } = await db
    .from("reference_videos")
    .insert({
      id,
      workspace_id: workspaceId,
      project_id: input.projectId ?? null,
      name: input.name,
      description: input.description ?? null,
      storage_path: storagePath,
      mime_type: input.mimeType,
      size_bytes: input.sizeBytes,
      status: "uploaded",
    })
    .select("id")
    .single();
  if (error) throw fromDbError(error);

  const { data: signed, error: signError } = await db.storage
    .from(REFERENCES_BUCKET)
    .createSignedUploadUrl(storagePath);
  if (signError || !signed?.signedUrl)
    throw new AnalyzerError("Could not prepare the upload. Please try again.", "unknown");
  return { id, uploadUrl: signed.signedUrl };
}

/** Marks the upload complete so the worker may claim it (member-scoped via RLS). */
export async function finalizeReferenceUpload(db: DB, videoId: string): Promise<void> {
  const { data, error } = await db
    .from("reference_videos")
    .update({ upload_finalized_at: new Date().toISOString() })
    .eq("id", videoId)
    .select("id")
    .maybeSingle();
  if (error) throw fromDbError(error);
  if (!data) throw new AnalyzerError("That reference video no longer exists.", "not_found");
}

/**
 * User-initiated creative analysis. The model chain comes from the API Hub
 * (usage is already recorded inside the Director's API Hub adapter), so no
 * double-counting here.
 */
export async function runAnalysis(
  db: DB,
  videoId: string,
  deps: Deps = {},
): Promise<{ model: string }> {
  const video = await loadReferenceVideo(db, videoId);
  if (!video) throw new AnalyzerError("That reference video no longer exists.", "not_found");
  if (!video.probe) throw new AnalyzerError("This video hasn't been probed yet.", "not_ready");

  const llms = await buildModelChain(db, video.workspaceId, deps, {
    mock: () => new MockAnalyzerLLM(),
  });
  const result = await runStructured(llms, {
    task: "analyzer.creative",
    system: systemPrompt,
    prompt: buildPrompt({
      name: video.name,
      description: video.description,
      probe: video.probe,
    }),
    schema: analysisOutputSchema,
  });

  const { error } = await db
    .from("reference_videos")
    .update({
      insights: result.value.insights as unknown as Json,
      guidance: result.value.guidance as unknown as Json,
      status: "analyzed",
    })
    .eq("id", videoId);
  if (error) throw fromDbError(error);
  return { model: result.model };
}

export async function deleteReferenceVideo(db: DB, videoId: string): Promise<void> {
  const { data, error } = await db.from("reference_videos").delete().eq("id", videoId).select("id");
  if (error) throw fromDbError(error);
  if (!data?.length)
    throw new AnalyzerError(
      "You can't delete that reference video, or it no longer exists.",
      "forbidden",
    );
}
