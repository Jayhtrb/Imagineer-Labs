"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  advanceProductionRun,
  cancelProductionRun,
  regenerateProductionStage,
  retryProductionStage,
  startProduction,
} from "@/lib/production/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

export interface StartProductionState {
  error?: string;
}

export interface AdvanceProductionState {
  ok: boolean;
  status?: string;
  progress?: number;
  error?: string;
}

function field(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

const topicSchema = z
  .string()
  .trim()
  .min(3, "Describe the topic in at least 3 characters.")
  .max(500);

export async function startProductionAction(
  _prev: StartProductionState,
  formData: FormData,
): Promise<StartProductionState> {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) return { error: "Sign in to start a production." };
  if (!hasRoleAtLeast(workspace.role, "member")) {
    return { error: "You need member access to start a production." };
  }
  const topicResult = topicSchema.safeParse(field(formData, "topic"));
  if (!topicResult.success) {
    return { error: topicResult.error.issues[0]?.message ?? "Describe the topic." };
  }
  const durationRaw = field(formData, "durationSeconds");
  const duration = durationRaw ? Number(durationRaw) : undefined;
  const brief: Record<string, unknown> = {
    topic: topicResult.data,
    creativeBrief: field(formData, "creativeBrief") || undefined,
    channelProfileId: field(formData, "channelProfileId") || undefined,
    platform: field(formData, "platform") || undefined,
    durationSeconds: duration && Number.isFinite(duration) ? duration : undefined,
    includeImages: formData.get("includeImages") === "on",
    includeNarration: formData.get("includeNarration") === "on",
    includeResearch: formData.get("includeResearch") === "on",
    includeSceneProduction: formData.get("includeSceneProduction") === "on",
    autopilot: true,
  };

  let runId: string;
  try {
    const db = await createClient();
    const result = await startProduction(db, {
      workspaceId: workspace.id,
      userId: viewer.user.id,
      brief,
    });
    runId = result.runId;
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Could not start the production.",
    };
  }
  revalidatePath("/productions");
  redirect(`/productions/${runId}`);
}

/** Advances the workflow one bounded batch. Called from the autopilot runner. */
export async function advanceProductionAction(runId: string): Promise<AdvanceProductionState> {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) return { ok: false, error: "Sign in to run productions." };
  if (!hasRoleAtLeast(workspace.role, "member")) {
    return { ok: false, error: "You need member access to run productions." };
  }
  try {
    const db = await createClient();
    const result = await advanceProductionRun(db, runId, viewer.user.id);
    return { ok: true, status: result.status, progress: result.progress };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "The production step failed.",
    };
  }
}

export async function cancelProductionFormAction(formData: FormData): Promise<void> {
  const runId = field(formData, "runId");
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!runId) redirect("/productions");
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/productions/${runId}?error=${encodeURIComponent("You need member access to cancel.")}`,
    );
  }
  try {
    const db = await createClient();
    await cancelProductionRun(db, runId, viewer.user.id);
  } catch (error) {
    redirect(
      `/productions/${runId}?error=${encodeURIComponent(
        error instanceof Error ? error.message : "Could not cancel the production.",
      )}`,
    );
  }
  revalidatePath(`/productions/${runId}`);
  revalidatePath("/productions");
}

export async function retryStageFormAction(formData: FormData): Promise<void> {
  const runId = field(formData, "runId");
  const stageKey = field(formData, "stageKey");
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!runId || !stageKey) redirect("/productions");
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/productions/${runId}?error=${encodeURIComponent("You need member access to retry stages.")}`,
    );
  }
  try {
    const db = await createClient();
    const result = await retryProductionStage(db, runId, stageKey);
    if (!result.ok) {
      redirect(`/productions/${runId}?error=${encodeURIComponent(result.reason)}`);
    }
  } catch (error) {
    redirect(
      `/productions/${runId}?error=${encodeURIComponent(
        error instanceof Error ? error.message : "Could not retry the stage.",
      )}`,
    );
  }
  revalidatePath(`/productions/${runId}`);
}

export async function regenerateStageFormAction(formData: FormData): Promise<void> {
  const runId = field(formData, "runId");
  const stageKey = field(formData, "stageKey");
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!runId || !stageKey) redirect("/productions");
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/productions/${runId}?error=${encodeURIComponent("You need member access to regenerate stages.")}`,
    );
  }
  try {
    const db = await createClient();
    const result = await regenerateProductionStage(db, runId, stageKey);
    if (!result.ok) {
      redirect(`/productions/${runId}?error=${encodeURIComponent(result.reason)}`);
    }
  } catch (error) {
    redirect(
      `/productions/${runId}?error=${encodeURIComponent(
        error instanceof Error ? error.message : "Could not regenerate the stage.",
      )}`,
    );
  }
  revalidatePath(`/productions/${runId}`);
}
