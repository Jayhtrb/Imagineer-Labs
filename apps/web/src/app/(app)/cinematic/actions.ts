"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createBrowserRenderJob } from "@/lib/browser-render/service";
import {
  getCinematicTemplate,
  renderCinematicTemplate,
  type CinematicTemplateId,
} from "@/lib/browser-render/cinematic-templates";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

export interface CinematicActionState {
  ok?: boolean;
  error?: string;
  jobId?: string;
}

const submitSchema = z.object({
  templateId: z.string(),
  durationSeconds: z.coerce.number().int().min(1).max(300),
});

export async function submitCinematicRenderAction(
  _prev: CinematicActionState,
  formData: FormData,
): Promise<CinematicActionState> {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) {
    return { error: "Sign in to create renders." };
  }
  if (!hasRoleAtLeast(workspace.role, "member")) {
    return { error: "You need member access to create renders." };
  }

  const parsed = submitSchema.safeParse({
    templateId: formData.get("templateId"),
    durationSeconds: formData.get("durationSeconds"),
  });
  if (!parsed.success) {
    return { error: "Invalid form data." };
  }

  const template = getCinematicTemplate(parsed.data.templateId as CinematicTemplateId);
  if (!template) {
    return { error: "Unknown template." };
  }

  const values: Record<string, string> = {};
  for (const field of template.fields) {
    const val = formData.get(`field_${field.key}`);
    values[field.key] = typeof val === "string" ? val : field.defaultValue;
  }

  const html = renderCinematicTemplate(template.id, values);
  const durationInFrames = Math.round(parsed.data.durationSeconds * template.fps);

  try {
    const db = await createClient();
    const job = await createBrowserRenderJob(db, {
      workspaceId: workspace.id,
      sceneHtml: html,
      width: template.width,
      height: template.height,
      fps: template.fps,
      durationInFrames,
    });

    revalidatePath("/cinematic");
    return { ok: true, jobId: job.id };
  } catch (err) {
    console.error("[Cinematic] submit error:", err);
    return { error: "Failed to queue render. Try again." };
  }
}
