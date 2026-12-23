import "server-only";

import { startProduction } from "@/lib/production/service";
import type { DB } from "@/lib/video/service";
import { BrowserStudioError } from "./types";
import { getStudioProject, inspectStudioVersion } from "./service";

/**
 * Hands a validated saved version to Autopilot: inspects the latest version,
 * then starts a normal production run whose scene 1 is the Browser Studio
 * project; the AI Director plans the script/storyboard, narration and images,
 * and the orchestrator executes/validates/mixes everything.
 */
export async function handoffStudioProjectToProduction(
  db: DB,
  input: {
    workspaceId: string;
    userId: string;
    projectId: string;
    versionId?: string | null;
    budget?: unknown;
    inspect?: boolean;
    /** Ask the production brief for the existing procedural music bed (off by default). */
    includeMusic?: boolean;
  },
): Promise<{ runId: string; productionProjectId: string; versionId: string }> {
  const bundle = await getStudioProject(db, input.workspaceId, input.projectId);
  if (!bundle)
    throw new BrowserStudioError("Browser Studio project not found.", false, "project_not_found");
  const version =
    (input.versionId
      ? bundle.versions.find((v) => v.id === input.versionId)
      : bundle.currentVersion) ?? null;
  if (!version)
    throw new BrowserStudioError(
      "The Browser Studio project has no saved version to hand off.",
      false,
      "no_version",
    );
  if (input.inspect !== false) {
    const inspected = await inspectStudioVersion(db, {
      workspaceId: input.workspaceId,
      versionId: version.id,
      force: true,
    });
    if (inspected.diagnostics.ok !== true) {
      const errors = [
        ...(Array.isArray(inspected.diagnostics.pageErrors)
          ? inspected.diagnostics.pageErrors
          : []),
        inspected.diagnostics.runtimeError ?? "",
      ].filter(Boolean);
      throw new BrowserStudioError(
        `The current Browser Studio version did not pass visual inspection${inspected.diagnostics.nonBlank === false ? " (blank frame)" : ""}${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}. Repair the scene and save a new version before handing it to Autopilot.`,
        false,
        "inspection_failed",
      );
    }
  }
  const targetDuration = Math.max(10, Math.min(24, Math.round(version.duration_seconds * 2)));
  // Follow the saved project's orientation so portrait Browser Studio / Cinematic
  // Scene Studio clips are handed off into a portrait composition, not stretched
  // into 16:9. Landscape projects keep the original 16:9 default.
  const portrait = Number(version.height) > Number(version.width);
  const brief = {
    topic: bundle.project.name,
    creativeBrief: [
      bundle.project.brief || bundle.project.description || "A short browser-animated explainer.",
      `The first scene is a hand-off Browser Studio animation titled "${version.title || bundle.project.name}". Use exactly 2 storyboard scenes: scene 1 is the Browser Studio animation (its storyboard narration must stay short, at most 10 words); scene 2 is a generated still. Keep the total narration short so the target duration is ${targetDuration}s.${portrait ? " Deliver in portrait 9:16; all scenes, captions and generated imagery must fit a vertical frame." : ""}`,
    ].join(" "),
    platform: "youtube",
    aspectRatio: portrait ? "9:16" : "16:9",
    durationSeconds: targetDuration,
    includeImages: true,
    includeNarration: true,
    includeSceneProduction: true,
    ...(input.includeMusic === true ? { includeMusic: true } : {}),
  };
  const result = await startProduction(db, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    brief,
    browserStudio: {
      projectId: bundle.project.id,
      versionId: version.id,
      sceneIndexes: [0],
    },
    ...(input.budget !== undefined ? { budget: input.budget } : {}),
  });
  return { runId: result.runId, productionProjectId: result.projectId, versionId: version.id };
}
