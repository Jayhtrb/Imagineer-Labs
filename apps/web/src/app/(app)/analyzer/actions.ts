"use server";

import "server-only";

import { guidanceToDirectorBrief, type Guidance } from "@imagineer/analyzer";
import { hasRoleAtLeast, type WorkspaceRole } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  AnalyzerError,
  createReferenceUpload,
  deleteReferenceVideo,
  finalizeReferenceUpload,
  loadReferenceVideo,
  runAnalysis,
} from "@/lib/analyzer/service";
import { createReferenceUploadSchema } from "@/lib/analyzer/schemas";
import { runVisionAnalysis } from "@/lib/analyzer/vision";
import { createSession } from "@/lib/director/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { assertWithinPlan, UsageLimitError } from "@/lib/usage/service";

/**
 * Video Analyzer actions. Every mutation re-authenticates and takes the
 * workspace from the session (never the client). Generation is only reachable
 * through the explicit `runAnalysisAction` server action.
 */

export interface AnalyzerActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  nonce?: number;
  /** Set by `createReferenceUploadAction` so the client can PUT the file. */
  uploadUrl?: string;
  videoId?: string;
}

const EMPTY_GUIDANCE: Guidance = {
  recommendations: [],
  templates: [],
  dos: [],
  donts: [],
};

async function requireRole(role: WorkspaceRole) {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace)
    throw new AnalyzerError("Sign in to analyze videos.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, role)) {
    throw new AnalyzerError(
      role === "admin"
        ? "Only admins can delete reference videos."
        : "Viewers can watch but not edit. Ask an admin for member access.",
      "forbidden",
    );
  }
  return workspace;
}

function failure(error: unknown): AnalyzerActionState {
  if (error instanceof UsageLimitError)
    return { ok: false, error: error.message, nonce: Date.now() };
  if (error instanceof AnalyzerError) return { ok: false, error: error.message, nonce: Date.now() };
  if (
    error &&
    typeof error === "object" &&
    "digest" in error &&
    String(error.digest).startsWith("NEXT_REDIRECT")
  )
    throw error;
  console.error("[analyzer] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

const text = (formData: FormData, name: string) => {
  const v = formData.get(name);
  return typeof v === "string" ? v : "";
};
const optional = (formData: FormData, name: string) => text(formData, name).trim() || undefined;

export async function createReferenceUploadAction(
  _prev: AnalyzerActionState,
  formData: FormData,
): Promise<AnalyzerActionState> {
  try {
    const workspace = await requireRole("member");
    const parsed = createReferenceUploadSchema.safeParse({
      name: text(formData, "name"),
      description: optional(formData, "description"),
      mimeType: text(formData, "mimeType"),
      sizeBytes: text(formData, "sizeBytes"),
      projectId: optional(formData, "projectId"),
    });
    if (!parsed.success)
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Invalid input.",
        nonce: Date.now(),
      };
    const result = await createReferenceUpload(await createClient(), workspace.id, parsed.data);
    return { ok: true, uploadUrl: result.uploadUrl, videoId: result.id, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function finalizeReferenceUploadAction(
  _prev: AnalyzerActionState,
  formData: FormData,
): Promise<AnalyzerActionState> {
  try {
    await requireRole("member");
    const videoId = text(formData, "videoId");
    if (!z.uuid().safeParse(videoId).success)
      return { ok: false, error: "Unknown video.", nonce: Date.now() };
    await finalizeReferenceUpload(await createClient(), videoId);
    return { ok: true, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function runAnalysisAction(
  _prev: AnalyzerActionState,
  formData: FormData,
): Promise<AnalyzerActionState> {
  try {
    const workspace = await requireRole("member");
    const db = await createClient();
    await assertWithinPlan(db, workspace.id, "maxAiGenerationsPerMonth");
    const videoId = text(formData, "videoId");
    if (!z.uuid().safeParse(videoId).success)
      return { ok: false, error: "Unknown video.", nonce: Date.now() };
    const { model } = await runAnalysis(db, videoId);
    revalidatePath(`/analyzer/${videoId}`);
    return { ok: true, message: `Analysis complete using ${model}.`, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function deleteReferenceVideoAction(
  _prev: AnalyzerActionState,
  formData: FormData,
): Promise<AnalyzerActionState> {
  try {
    await requireRole("admin");
    const videoId = text(formData, "videoId");
    if (!z.uuid().safeParse(videoId).success)
      return { ok: false, error: "Unknown video.", nonce: Date.now() };
    await deleteReferenceVideo(await createClient(), videoId);
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/analyzer", "layout");
  redirect("/analyzer");
}

export async function useInDirectorAction(
  _prev: AnalyzerActionState,
  formData: FormData,
): Promise<AnalyzerActionState> {
  let sessionId: string;
  try {
    const workspace = await requireRole("member");
    const videoId = text(formData, "videoId");
    if (!z.uuid().safeParse(videoId).success)
      return { ok: false, error: "Unknown video.", nonce: Date.now() };
    const db = await createClient();
    const video = await loadReferenceVideo(db, videoId);
    if (!video)
      return { ok: false, error: "That reference video no longer exists.", nonce: Date.now() };
    if (!video.guidance)
      return {
        ok: false,
        error: "Analyze this video first to unlock guidance.",
        nonce: Date.now(),
      };

    const seed = guidanceToDirectorBrief({
      guidance: video.guidance ?? EMPTY_GUIDANCE,
      name: video.name,
      description: video.description,
      durationSeconds: video.durationSeconds,
      tone: video.insights?.narration.tone ?? undefined,
      hook: video.insights?.hooks[0]?.description ?? undefined,
    });
    // Creating a session without a project creates one — enforce the project limit.
    if (!video.projectId) await assertWithinPlan(db, workspace.id, "maxProjects");
    sessionId = await createSession(db, workspace.id, {
      brief: {
        idea: seed.idea,
        platform: seed.platform,
        tone: seed.tone,
        audience: seed.audience,
        language: "en",
        durationSeconds: seed.durationSeconds,
      },
      projectId: video.projectId ?? undefined,
      projectName: video.name,
      title: seed.title,
    });
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/director");
  redirect(`/director/${sessionId}`);
}

/** Vision pass over the video's keyframes (image-capable model). */
export async function analyzeVisionAction(
  _prev: AnalyzerActionState,
  formData: FormData,
): Promise<AnalyzerActionState> {
  try {
    await requireRole("member");
    const videoId = String(formData.get("videoId") ?? "");
    if (!z.uuid().safeParse(videoId).success)
      return { ok: false, error: "Unknown video.", nonce: Date.now() };
    const db = await createClient();
    const result = await runVisionAnalysis(db, videoId);
    if (!result)
      return {
        ok: false,
        error:
          "No keyframes or vision model available yet. Keyframes are extracted when the worker probes the video; connect a vision model (OpenAI/Gemini/Anthropic) in the API Hub.",
        nonce: Date.now(),
      };
    revalidatePath(`/analyzer/${videoId}`);
    return { ok: true, message: `Frames analyzed with ${result.model}.`, nonce: Date.now() };
  } catch (error) {
    if (error instanceof AnalyzerError)
      return { ok: false, error: error.message, nonce: Date.now() };
    console.error("[analyzer] vision failed", error instanceof Error ? error.name : "unknown");
    return { ok: false, error: "Something went wrong analyzing the frames.", nonce: Date.now() };
  }
}
