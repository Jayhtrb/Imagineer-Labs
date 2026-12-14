"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  cancelProductionRun,
  regenerateProductionStage,
  retryProductionStage,
  startProduction,
} from "@/lib/production/service";
import {
  getProductionRunStatus,
  getProductionWorkers,
  type ProductionRunStatusSnapshot,
  type ProductionWorkersSummary,
} from "@/lib/production/worker-runtime";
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

/** Optional per-run budget fields from the production form. */
function parseBudget(formData: FormData): Record<string, unknown> {
  const budget: Record<string, unknown> = {};
  const numeric = (key: string): number | null => {
    const raw = field(formData, key);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
  };
  const maxCostUsd = numeric("maxCostUsd");
  if (maxCostUsd != null) budget.maxCostUsd = maxCostUsd;
  const maxTokens = numeric("maxTokens");
  if (maxTokens != null) budget.maxTokens = Math.round(maxTokens);
  const maxImages = numeric("maxImages");
  if (maxImages != null) budget.maxImages = Math.round(maxImages);
  const maxNarrationCharacters = numeric("maxNarrationCharacters");
  if (maxNarrationCharacters != null)
    budget.maxNarrationCharacters = Math.round(maxNarrationCharacters);
  budget.allowUnknownCosts = formData.get("allowUnknownCosts") === "on";
  return budget;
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
  const toleranceRaw = field(formData, "durationToleranceSeconds");
  const tolerance =
    toleranceRaw !== "" && Number.isFinite(Number(toleranceRaw)) && Number(toleranceRaw) >= 0
      ? Number(toleranceRaw)
      : undefined;
  const brief: Record<string, unknown> = {
    topic: topicResult.data,
    creativeBrief: field(formData, "creativeBrief") || undefined,
    channelProfileId: field(formData, "channelProfileId") || undefined,
    platform: field(formData, "platform") || undefined,
    durationSeconds: duration && Number.isFinite(duration) ? duration : undefined,
    durationToleranceSeconds: tolerance,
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
      budget: parseBudget(formData),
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

export interface ProductionStatusState {
  ok: boolean;
  snapshot?: ProductionRunStatusSnapshot;
  workers?: ProductionWorkersSummary;
  error?: string;
}

/**
 * Live status for the read-only production poller. It never advances the
 * workflow — the persistent worker owns execution.
 */
export async function productionStatusAction(runId: string): Promise<ProductionStatusState> {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) return { ok: false, error: "Sign in to view this production." };
  try {
    const db = await createClient();
    const snapshot = await getProductionRunStatus(db, runId);
    if (!snapshot || snapshot.workspaceId !== workspace.id) {
      return { ok: false, error: "Production not found." };
    }
    const workers = await getProductionWorkers(db, workspace.id);
    return { ok: true, snapshot, workers };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not load the production status.",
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
