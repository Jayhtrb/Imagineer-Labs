"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  evaluateExternalCapabilities,
  listCapabilityEvaluations,
  reviewCapabilityEvaluation,
} from "@/lib/production/evaluations";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

function field(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/** Runs the static evaluator (never executes anything; records pending reviews only). */
export async function runEvaluationsFormAction(): Promise<void> {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/capabilities?error=${encodeURIComponent("You need member access to evaluate capabilities.")}`,
    );
  }
  let message: string;
  try {
    const db = await createClient();
    const result = await evaluateExternalCapabilities(db, workspace.id, {
      refreshConnectors: hasRoleAtLeast(workspace.role, "admin"),
    });
    const notes = [
      result.evaluated > 0 ? `${result.evaluated} new` : "",
      result.refreshed > 0 ? `${result.refreshed} refreshed` : "",
      result.preserved > 0 ? `${result.preserved} human decision(s) preserved` : "",
      result.skippedConnectorRefresh > 0
        ? `${result.skippedConnectorRefresh} connector evaluation(s) need an admin`
        : "",
    ].filter(Boolean);
    message =
      notes.length > 0
        ? `Static evaluation complete: ${notes.join(", ")}. Nothing is activated automatically.`
        : "Static evaluation complete; all evaluations were already current. Nothing is activated automatically.";
  } catch (error) {
    redirect(
      `/capabilities?error=${encodeURIComponent(
        error instanceof Error ? error.message : "The static evaluation could not run.",
      )}`,
    );
  }
  revalidatePath("/capabilities");
  redirect(`/capabilities?evaluated=${encodeURIComponent(message)}`);
}

/** Explicit human review. Connector approvals require admin; skill reviews require member. */
export async function reviewEvaluationFormAction(formData: FormData): Promise<void> {
  const evaluationId = field(formData, "evaluationId");
  const decision = field(formData, "decision");
  if (!evaluationId || (decision !== "approved" && decision !== "rejected")) {
    redirect(`/capabilities?error=${encodeURIComponent("Choose approve or reject.")}`);
  }
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/capabilities?error=${encodeURIComponent("You need member access to review evaluations.")}`,
    );
  }
  try {
    const db = await createClient();
    const evaluations = await listCapabilityEvaluations(db, workspace.id);
    const current = evaluations.find((evaluation) => evaluation.id === evaluationId);
    if (!current) throw new Error("The capability evaluation was not found.");
    if (current.targetType === "connector" && !hasRoleAtLeast(workspace.role, "admin")) {
      throw new Error("Only workspace admins can review and approve external integrations.");
    }
    await reviewCapabilityEvaluation(db, evaluationId, decision, viewer.user.id);
  } catch (error) {
    redirect(
      `/capabilities?error=${encodeURIComponent(
        error instanceof Error ? error.message : "The evaluation could not be reviewed.",
      )}`,
    );
  }
  revalidatePath("/capabilities");
  redirect(
    `/capabilities?reviewed=${encodeURIComponent(
      decision === "approved"
        ? "Capability approved. It can now be selected by the AI Director when its other availability checks pass."
        : "Capability rejected. It cannot be selected.",
    )}`,
  );
}
