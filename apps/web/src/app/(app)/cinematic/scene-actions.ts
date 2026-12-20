"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import {
  CINEMATIC_ORIENTATIONS,
  CINEMATIC_QUALITIES,
  CINEMATIC_TEMPLATE_IDS,
  type CinematicOrientation,
  type CinematicQuality,
  type CinematicTemplateId,
} from "@/lib/cinematic-scene/types";
import {
  CinematicSceneError,
  generateCinematicScene,
  getCinematicSceneView,
  queueCinematicSceneRender,
  sendCinematicSceneToProduction,
  updateCinematicScene,
  type CinematicSceneView,
} from "@/lib/cinematic-scene/service";
import { CinematicAiError } from "@/lib/cinematic-scene/ai";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

/**
 * Server actions for the Cinematic Scene Studio. Authentication, workspace
 * membership and role checks are repeated here; persistence is authorized by
 * the existing Browser Studio RLS and the browser renderer queue. No provider
 * keys or privileged clients are exposed to the client.
 */

export interface CinematicActionResult {
  ok?: boolean;
  scene?: CinematicSceneView;
  error?: string;
  message?: string;
  runId?: string;
}

const MAX_PROMPT = 1800;
const MAX_REFERENCE_BYTES = 6 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireMember() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace)
    return { error: "Sign in to use the Cinematic Scene Studio." as const };
  if (!hasRoleAtLeast(workspace.role, "member")) {
    return { error: "You need member access to create cinematic scenes." as const };
  }
  return { db: await createClient(), workspace, user: viewer.user };
}

function messageFrom(error: unknown): string {
  if (error instanceof CinematicAiError || error instanceof CinematicSceneError)
    return error.message;
  if (error instanceof Error) {
    if (/plan limit|maxProjects|workspace limit/i.test(error.message)) return error.message;
    return error.message.length <= 300 ? error.message : "Something went wrong. Please try again.";
  }
  return "Something went wrong. Please try again.";
}

function refresh() {
  revalidatePath("/cinematic");
  revalidatePath("/productions");
}

export async function generateCinematicSceneAction(
  formData: FormData,
): Promise<CinematicActionResult> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const idea = String(formData.get("sceneIdea") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const templateRaw = String(formData.get("templateChoice") ?? "auto");
  const orientationRaw = String(formData.get("orientation") ?? "landscape");
  const qualityRaw = String(formData.get("quality") ?? "standard");
  const duration = Number(formData.get("durationSeconds") ?? 8);
  const shotCount = Number(formData.get("shotCount") ?? 1);
  if (idea.length > MAX_PROMPT)
    return { error: `Keep the scene idea under ${MAX_PROMPT} characters.` };
  if (name.length > 120) return { error: "Keep the scene name under 120 characters." };
  const templateChoice: "auto" | CinematicTemplateId =
    templateRaw === "auto" || (CINEMATIC_TEMPLATE_IDS as readonly string[]).includes(templateRaw)
      ? (templateRaw as "auto" | CinematicTemplateId)
      : "auto";
  if (!(CINEMATIC_ORIENTATIONS as readonly string[]).includes(orientationRaw))
    return { error: "Choose landscape or portrait." };
  if (!(CINEMATIC_QUALITIES as readonly string[]).includes(qualityRaw))
    return { error: "Choose a valid render quality." };
  if (!Number.isFinite(duration) || duration < 4 || duration > 12)
    return { error: "Choose a total duration between 4 and 12 seconds." };
  if (!Number.isFinite(shotCount) || shotCount < 1 || shotCount > 4)
    return { error: "Choose between 1 and 4 shots." };
  const reference = formData.get("reference");
  let referenceFile: { bytes: Uint8Array; name: string; mimeType: string } | null = null;
  if (reference instanceof File && reference.size > 0) {
    if (reference.size > MAX_REFERENCE_BYTES)
      return { error: "The reference image is too large. Upload a PNG, JPEG or WebP under 6 MB." };
    if (!/^image\/(png|jpeg|webp)$/i.test(reference.type))
      return { error: "The reference image must be a PNG, JPEG or WebP file." };
    referenceFile = {
      bytes: new Uint8Array(await reference.arrayBuffer()),
      name: reference.name || "reference-image",
      mimeType: reference.type,
    };
  }
  if (!idea && !referenceFile)
    return { error: "Describe the scene or upload a reference image first." };
  try {
    const scene = await generateCinematicScene(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      name: name || undefined,
      prompt: idea,
      templateChoice,
      orientation: orientationRaw as CinematicOrientation,
      quality: qualityRaw as CinematicQuality,
      durationSeconds: Math.round(duration),
      shotCount: Math.round(shotCount),
      referenceFile,
    });
    refresh();
    return {
      ok: true,
      scene,
      message: referenceFile
        ? "Reference analysed and cinematic scene generated. Preview it below, adjust the look and camera, then render."
        : "Cinematic scene generated. Preview it below, adjust the look and camera, then render.",
    };
  } catch (error) {
    console.error(
      "[cinematic-scene] generate failed",
      error instanceof Error ? error.name : "unknown",
    );
    return { error: messageFrom(error) };
  }
}

export async function updateCinematicSceneAction(input: {
  sceneId: string;
  spec: unknown;
  name?: string;
}): Promise<CinematicActionResult> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  if (!UUID.test(String(input?.sceneId ?? "")))
    return { error: "That cinematic scene is invalid." };
  try {
    const scene = await updateCinematicScene(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      sceneId: input.sceneId,
      spec: input.spec,
      name: input.name,
    });
    refresh();
    return { ok: true, scene, message: "Changes saved and preview refreshed." };
  } catch (error) {
    console.error(
      "[cinematic-scene] update failed",
      error instanceof Error ? error.name : "unknown",
    );
    return { error: messageFrom(error) };
  }
}

export async function renderCinematicSceneAction(input: {
  sceneId: string;
  spec: unknown;
  quality: CinematicQuality;
}): Promise<CinematicActionResult> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  if (!UUID.test(String(input?.sceneId ?? "")))
    return { error: "That cinematic scene is invalid." };
  if (!(CINEMATIC_QUALITIES as readonly string[]).includes(String(input?.quality))) {
    return { error: "Choose a valid render quality." };
  }
  try {
    const scene = await queueCinematicSceneRender(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      sceneId: input.sceneId,
      spec: input.spec,
      quality: input.quality,
    });
    refresh();
    return {
      ok: true,
      scene,
      message:
        "Render queued on the existing browser worker. The clip appears here when it finishes — keep this page open; you can also come back later.",
    };
  } catch (error) {
    console.error(
      "[cinematic-scene] render failed",
      error instanceof Error ? error.name : "unknown",
    );
    return { error: messageFrom(error) };
  }
}

export async function refreshCinematicSceneAction(sceneId: string): Promise<CinematicActionResult> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  if (!UUID.test(String(sceneId ?? ""))) return { error: "That cinematic scene is invalid." };
  try {
    const scene = await getCinematicSceneView(auth.db, auth.workspace.id, sceneId);
    if (!scene) return { error: "That cinematic scene no longer exists." };
    return { ok: true, scene };
  } catch (error) {
    return { error: messageFrom(error) };
  }
}

export async function sendCinematicSceneToProductionAction(
  sceneId: string,
): Promise<CinematicActionResult> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  if (!UUID.test(String(sceneId ?? ""))) return { error: "That cinematic scene is invalid." };
  try {
    const result = await sendCinematicSceneToProduction(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      sceneId,
    });
    refresh();
    return {
      ok: true,
      runId: result.runId,
      message:
        "Sent to Autopilot. Open the production run to follow planning, narration, music, the mixed final render and AWAITING REVIEW.",
    };
  } catch (error) {
    console.error(
      "[cinematic-scene] send-to-production failed",
      error instanceof Error ? error.name : "unknown",
    );
    return { error: messageFrom(error) };
  }
}
