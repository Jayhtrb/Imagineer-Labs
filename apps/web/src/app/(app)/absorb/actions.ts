"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AnalyzerError, loadReferenceVideo, runAnalysis } from "@/lib/analyzer/service";
import { runVisionAnalysis } from "@/lib/analyzer/vision";
import { createSkill } from "@/lib/skills/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

/**
 * "Absorb skill": analyze a reference video and save what the AI learned as a
 * reusable Skill Library entry (hooks, pacing, scenes, narration, visual
 * patterns → production guidance).
 */

export interface AbsorbActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  nonce?: number;
}

async function requireMember() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace)
    throw new AnalyzerError("Sign in to absorb a skill.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, "member")) {
    throw new AnalyzerError(
      "Viewers can't create skills. Ask an admin for member access.",
      "forbidden",
    );
  }
  return workspace;
}

export async function absorbSkillAction(
  _prev: AbsorbActionState,
  formData: FormData,
): Promise<AbsorbActionState> {
  try {
    const workspace = await requireMember();
    const videoId = String(formData.get("videoId") ?? "");
    if (!z.uuid().safeParse(videoId).success)
      return { ok: false, error: "Unknown video.", nonce: Date.now() };

    const db = await createClient();
    let video = await loadReferenceVideo(db, videoId);
    if (!video) return { ok: false, error: "That video no longer exists.", nonce: Date.now() };
    if (!video.probe)
      return {
        ok: false,
        error:
          "This video is still being processed (or the render worker isn't running). Try again shortly.",
        nonce: Date.now(),
      };

    // Run the creative analysis if it hasn't been done yet.
    if (!video.insights || !video.guidance) {
      await runAnalysis(db, videoId);
      video = await loadReferenceVideo(db, videoId);
    }
    if (!video?.insights || !video.guidance)
      return { ok: false, error: "The analysis didn't produce a usable skill.", nonce: Date.now() };

    // Vision pass over the keyframes (best-effort, bounded so the action can't hang).
    if (!video.vision) {
      try {
        const vision = await Promise.race([
          runVisionAnalysis(db, videoId).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 35_000)),
        ]);
        if (vision) video = (await loadReferenceVideo(db, videoId)) ?? video;
      } catch {
        // Keep going without vision.
      }
    }
    // Always reload so a vision result stored just now (or by a prior run) is included.
    video = (await loadReferenceVideo(db, videoId)) ?? video;

    await createSkill(db, workspace.id, {
      name: `Absorbed: ${video.name}`.slice(0, 160),
      kind: "framework",
      description: (video.description ?? `Learned from the reference video "${video.name}".`).slice(
        0,
        500,
      ),
      content: {
        absorbed_from: "reference_video",
        probe: video.probe,
        insights: video.insights,
        guidance: video.guidance,
        ...(video.vision ? { vision: video.vision } : {}),
        ...(video.keyframes ? { keyframes: video.keyframes } : {}),
      },
      platform: null,
      tags: ["absorbed", "reference"],
      source: "analysis",
    });

    revalidatePath("/absorb");
    revalidatePath("/skills");
    revalidatePath("/quick-reel");
    return {
      ok: true,
      message: "Skill absorbed — it's now in your Skill Library and the Quick Reel picker.",
      nonce: Date.now(),
    };
  } catch (error) {
    if (error instanceof AnalyzerError)
      return { ok: false, error: error.message, nonce: Date.now() };
    console.error("[absorb] unexpected error", error instanceof Error ? error.name : "unknown");
    return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
  }
}
