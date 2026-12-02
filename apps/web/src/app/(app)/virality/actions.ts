"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runReviewSchema } from "@/lib/skills/schemas";
import {
  deleteReview,
  loadReview,
  runReview,
  SkillsError,
  type ReviewSummary,
} from "@/lib/skills/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { assertWithinPlan, UsageLimitError } from "@/lib/usage/service";

/**
 * Virality Lab actions. `runReviewAction` is the explicit, user-initiated
 * generation entry point; nothing runs a model automatically.
 */

export interface ReviewActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  review?: ReviewSummary;
  nonce?: number;
}

async function requireMember() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) throw new SkillsError("Sign in to run a review.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, "member")) {
    throw new SkillsError(
      "Viewers can read but not run reviews. Ask an admin for member access.",
      "forbidden",
    );
  }
  return workspace;
}

async function requireAdmin() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) throw new SkillsError("Sign in to manage reviews.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, "admin")) {
    throw new SkillsError("Only admins can delete reviews.", "forbidden");
  }
  return workspace;
}

function failure(error: unknown): ReviewActionState {
  if (error instanceof UsageLimitError)
    return { ok: false, error: error.message, nonce: Date.now() };
  if (error instanceof SkillsError) return { ok: false, error: error.message, nonce: Date.now() };
  if (
    error &&
    typeof error === "object" &&
    "digest" in error &&
    String(error.digest).startsWith("NEXT_REDIRECT")
  )
    throw error;
  console.error("[virality] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

export async function runReviewAction(
  _prev: ReviewActionState,
  formData: FormData,
): Promise<ReviewActionState> {
  try {
    const workspace = await requireMember();
    const db = await createClient();
    await assertWithinPlan(db, workspace.id, "maxAiGenerationsPerMonth");
    const contentText = text(formData, "content").trim();
    if (!contentText)
      return {
        ok: false,
        error: "Paste a hook, script or storyboard to review.",
        nonce: Date.now(),
      };

    const platform = text(formData, "platform").trim() || undefined;
    const parsed = runReviewSchema.safeParse({
      targetType: text(formData, "targetType"),
      content: { text: contentText.slice(0, 50_000) },
      platform,
    });
    if (!parsed.success)
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Check the review input.",
        nonce: Date.now(),
      };

    const { id } = await runReview(db, workspace.id, parsed.data);
    const review = await loadReview(db, id);
    revalidatePath("/virality");
    return {
      ok: true,
      message: review?.scores
        ? `Review complete — overall ${review.scores.overall}/100.`
        : "Review complete.",
      review: review ?? undefined,
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}

export async function deleteReviewAction(
  _prev: ReviewActionState,
  formData: FormData,
): Promise<ReviewActionState> {
  try {
    await requireAdmin();
    const id = text(formData, "id");
    if (!z.uuid().safeParse(id).success)
      return { ok: false, error: "Unknown review.", nonce: Date.now() };
    await deleteReview(await createClient(), id);
    revalidatePath("/virality");
    return { ok: true, message: "Review deleted.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}
