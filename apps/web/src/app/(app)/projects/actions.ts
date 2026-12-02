"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  compositionSettingsSchema,
  newCompositionSchema,
  projectInputSchema,
  specUpdateSchema,
} from "@/lib/video/schemas";
import {
  cancelRender,
  createComposition,
  createProject,
  deleteComposition,
  requestRender,
  updateCompositionSettings,
  updateCompositionSpec,
  VideoError,
} from "@/lib/video/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { assertWithinPlan, UsageLimitError } from "@/lib/usage/service";

/**
 * Video engine mutations. Each action re-authenticates and validates input;
 * RLS and RPC role checks remain the authorization boundary. The workspace is
 * always taken from the server-side session, never from the client.
 */

export interface VideoActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  details?: { path: string; message: string }[];
  /** Set by saves: the composition's new revision. */
  revision?: number;
  /** The save was rejected because a newer revision exists. */
  conflict?: boolean;
  nonce?: number;
}

async function requireMember() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) throw new VideoError("Sign in to work on videos.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, "member")) {
    throw new VideoError(
      "Viewers can watch but not edit. Ask an admin for member access.",
      "forbidden",
    );
  }
  return workspace;
}

function failure(error: unknown): VideoActionState {
  if (error instanceof UsageLimitError)
    return { ok: false, error: error.message, nonce: Date.now() };
  if (error instanceof VideoError) {
    return {
      ok: false,
      error: error.message,
      details: error.details?.slice(0, 20),
      conflict: error.code === "conflict" || undefined,
      nonce: Date.now(),
    };
  }
  // Never leak internals; Next's redirect() errors must propagate.
  if (
    error &&
    typeof error === "object" &&
    "digest" in error &&
    String(error.digest).startsWith("NEXT_REDIRECT")
  )
    throw error;
  console.error("[video] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

const firstIssue = (issues: { message: string }[]) => ({
  ok: false,
  error: issues[0]?.message ?? "Invalid input.",
  nonce: Date.now(),
});

export async function createProjectAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  let projectId: string;
  try {
    const workspace = await requireMember();
    await assertWithinPlan(await createClient(), workspace.id, "maxProjects");
    const parsed = projectInputSchema.safeParse({
      name: text(formData, "name"),
      description: text(formData, "description"),
    });
    if (!parsed.success) return firstIssue(parsed.error.issues);
    projectId = await createProject(await createClient(), {
      workspaceId: workspace.id,
      ...parsed.data,
    });
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/projects");
  redirect(`/projects/${projectId}`);
}

export async function createCompositionAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  let target: string;
  try {
    const workspace = await requireMember();
    const parsed = newCompositionSchema.safeParse({
      projectId: text(formData, "projectId"),
      name: text(formData, "name"),
      template: text(formData, "template"),
      width: text(formData, "width"),
      height: text(formData, "height"),
      fps: text(formData, "fps"),
    });
    if (!parsed.success) return firstIssue(parsed.error.issues);
    const id = await createComposition(await createClient(), {
      workspaceId: workspace.id,
      ...parsed.data,
    });
    target = `/projects/${parsed.data.projectId}/compositions/${id}`;
  } catch (error) {
    return failure(error);
  }
  redirect(target);
}

export async function saveSettingsAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    await requireMember();
    const sceneSeconds: Record<string, string> = {};
    for (const [key, value] of formData.entries()) {
      if (key.startsWith("scene:") && typeof value === "string") sceneSeconds[key.slice(6)] = value;
    }
    const parsed = compositionSettingsSchema.safeParse({
      compositionId: text(formData, "compositionId"),
      name: text(formData, "name"),
      width: text(formData, "width"),
      height: text(formData, "height"),
      fps: text(formData, "fps"),
      sceneSeconds,
      expectedRevision: text(formData, "expectedRevision") || undefined,
    });
    if (!parsed.success) return firstIssue(parsed.error.issues);
    await updateCompositionSettings(await createClient(), parsed.data);
    revalidatePath(`/projects`, "layout");
    return { ok: true, message: "Settings saved.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function saveSpecAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    await requireMember();
    const parsed = specUpdateSchema.safeParse({
      compositionId: text(formData, "compositionId"),
      spec: text(formData, "spec"),
      expectedRevision: text(formData, "expectedRevision"),
      source: text(formData, "source") || undefined,
      summary: text(formData, "summary") || undefined,
    });
    if (!parsed.success) return firstIssue(parsed.error.issues);
    const { revision } = await updateCompositionSpec(
      await createClient(),
      parsed.data.compositionId,
      parsed.data.spec,
      {
        expectedRevision: parsed.data.expectedRevision,
        source: parsed.data.source,
        summary: parsed.data.summary ?? "Edited in Code Mode",
      },
    );
    revalidatePath(`/projects`, "layout");
    return { ok: true, message: `Saved as revision ${revision}.`, revision, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function deleteCompositionAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  const projectId = text(formData, "projectId");
  try {
    await requireMember();
    await deleteComposition(await createClient(), text(formData, "compositionId"));
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/projects", "layout");
  redirect(/^[0-9a-f-]{36}$/i.test(projectId) ? `/projects/${projectId}` : "/projects");
}

export async function requestRenderAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    const workspace = await requireMember();
    await assertWithinPlan(await createClient(), workspace.id, "maxRendersPerMonth");
    await requestRender(await createClient(), text(formData, "compositionId"));
    revalidatePath("/renders");
    revalidatePath("/projects", "layout");
    return {
      ok: true,
      message: "Render queued. A worker will pick it up shortly.",
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}

export async function cancelRenderAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    await requireMember();
    const canceled = await cancelRender(await createClient(), text(formData, "jobId"));
    revalidatePath("/renders");
    revalidatePath("/projects", "layout");
    return canceled
      ? { ok: true, message: "Render canceled.", nonce: Date.now() }
      : { ok: false, error: "That render already finished.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}
