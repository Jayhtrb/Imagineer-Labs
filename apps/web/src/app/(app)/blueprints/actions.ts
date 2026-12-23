"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { ASPECT_RATIOS, PLATFORM_IDS } from "@imagineer/director";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  approveBlueprint,
  archiveBlueprint,
  getBlueprintRecord,
  planBlueprint,
} from "@/lib/production/blueprints";
import { startProduction } from "@/lib/production/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

export interface PlanBlueprintState {
  error?: string;
}

function field(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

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
  if (maxNarrationCharacters != null) {
    budget.maxNarrationCharacters = Math.round(maxNarrationCharacters);
  }
  budget.allowUnknownCosts = formData.get("allowUnknownCosts") === "on";
  return budget;
}

const intentSchema = z
  .string()
  .trim()
  .min(3, "Describe the creative intent in at least 3 characters.")
  .max(3000, "Keep the creative intent under 3000 characters.");

export async function planBlueprintAction(
  _prev: PlanBlueprintState,
  formData: FormData,
): Promise<PlanBlueprintState> {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) return { error: "Sign in to plan a capability blueprint." };
  if (!hasRoleAtLeast(workspace.role, "member")) {
    return { error: "You need member access to plan a capability blueprint." };
  }
  const intentResult = intentSchema.safeParse(field(formData, "intent"));
  if (!intentResult.success) {
    return { error: intentResult.error.issues[0]?.message ?? "Describe the creative intent." };
  }
  const platformRaw = field(formData, "platform");
  const platform = (PLATFORM_IDS as readonly string[]).includes(platformRaw) ? platformRaw : null;
  const aspectRaw = field(formData, "aspectRatio");
  const aspectRatio = (ASPECT_RATIOS as readonly string[]).includes(aspectRaw) ? aspectRaw : null;
  const durationRaw = field(formData, "durationSeconds");
  const durationNumber = durationRaw ? Number(durationRaw) : NaN;
  const durationSeconds =
    Number.isFinite(durationNumber) && durationNumber >= 10 && durationNumber <= 600
      ? Math.round(durationNumber)
      : null;
  const channelProfileId = field(formData, "channelProfileId") || null;

  let blueprintId: string;
  try {
    const db = await createClient();
    const result = await planBlueprint(db, {
      workspaceId: workspace.id,
      userId: viewer.user.id,
      intent: intentResult.data,
      platform,
      aspectRatio,
      durationSeconds,
      channelProfileId,
    });
    blueprintId = result.record.id;
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "The capability blueprint could not be planned.",
    };
  }
  revalidatePath("/blueprints");
  redirect(`/blueprints/${blueprintId}`);
}

/** Creates a P0 production from a validated blueprint (skills, models and stage plan honored). */
export async function startFromBlueprintFormAction(formData: FormData): Promise<void> {
  const blueprintId = field(formData, "blueprintId");
  if (!blueprintId) redirect("/blueprints");
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/blueprints/${blueprintId}?error=${encodeURIComponent("You need member access to create a production.")}`,
    );
  }
  let runId: string | null = null;
  try {
    const db = await createClient();
    const record = await getBlueprintRecord(db, workspace.id, blueprintId);
    if (!record) throw new Error("The capability blueprint was not found.");
    if (record.status === "archived") {
      throw new Error("This blueprint is archived; re-plan it before creating a production.");
    }
    const blueprint = record.blueprint;
    const stageTypes = new Set(blueprint.stagePlan.map((stage) => stage.type));
    const creativeBrief = [
      blueprint.intent,
      blueprint.summary,
      blueprint.creativeDirection.styleNotes,
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 5000);
    const toleranceRaw = field(formData, "durationToleranceSeconds");
    const tolerance =
      toleranceRaw !== "" && Number.isFinite(Number(toleranceRaw)) && Number(toleranceRaw) >= 0
        ? Number(toleranceRaw)
        : undefined;
    const brief: Record<string, unknown> = {
      topic: blueprint.intent.slice(0, 480),
      creativeBrief,
      platform: blueprint.format.platform,
      aspectRatio: blueprint.format.aspectRatio,
      durationSeconds: blueprint.format.durationSeconds,
      durationToleranceSeconds: tolerance,
      includeImages: stageTypes.has("assets"),
      includeNarration: stageTypes.has("narration"),
      includeResearch: false,
      includeSceneProduction: false,
      autopilot: true,
      channelProfileId: record.channelProfileId ?? undefined,
    };
    const result = await startProduction(db, {
      workspaceId: workspace.id,
      userId: viewer.user.id,
      brief,
      blueprintId,
      budget: parseBudget(formData),
    });
    runId = result.runId;
  } catch (error) {
    redirect(
      `/blueprints/${blueprintId}?error=${encodeURIComponent(
        error instanceof Error
          ? error.message
          : "The production could not be created from this blueprint.",
      )}`,
    );
  }
  revalidatePath("/productions");
  revalidatePath(`/blueprints/${blueprintId}`);
  redirect(`/productions/${runId}`);
}

/** Human sign-off on a planned blueprint; required before a production can be created. */
export async function approveBlueprintFormAction(formData: FormData): Promise<void> {
  const blueprintId = field(formData, "blueprintId");
  if (!blueprintId) redirect("/blueprints");
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/blueprints/${blueprintId}?error=${encodeURIComponent("You need member access to approve a blueprint.")}`,
    );
  }
  try {
    const db = await createClient();
    await approveBlueprint(db, workspace.id, blueprintId);
  } catch (error) {
    redirect(
      `/blueprints/${blueprintId}?error=${encodeURIComponent(
        error instanceof Error ? error.message : "The blueprint could not be approved.",
      )}`,
    );
  }
  revalidatePath("/blueprints");
  revalidatePath(`/blueprints/${blueprintId}`);
  redirect(`/blueprints/${blueprintId}`);
}

export async function archiveBlueprintFormAction(formData: FormData): Promise<void> {
  const blueprintId = field(formData, "blueprintId");
  if (!blueprintId) redirect("/blueprints");
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/blueprints/${blueprintId}?error=${encodeURIComponent("You need member access to archive a blueprint.")}`,
    );
  }
  try {
    const db = await createClient();
    await archiveBlueprint(db, workspace.id, blueprintId);
  } catch (error) {
    redirect(
      `/blueprints/${blueprintId}?error=${encodeURIComponent(
        error instanceof Error ? error.message : "The blueprint could not be archived.",
      )}`,
    );
  }
  revalidatePath("/blueprints");
  revalidatePath(`/blueprints/${blueprintId}`);
  redirect(`/blueprints/${blueprintId}`);
}
