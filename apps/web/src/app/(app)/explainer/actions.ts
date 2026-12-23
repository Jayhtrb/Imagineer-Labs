"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createBrowserRenderJob } from "@/lib/browser-render/service";
import { buildExplainerSceneHtml, getExplainerStyle } from "@/lib/explainer-video/styles";
import {
  getTemplate,
  renderTemplate,
  type TemplateId,
} from "@/lib/browser-render/explainer-templates";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

export interface ExplainerActionState {
  ok?: boolean;
  error?: string;
  jobId?: string;
}

const submitSchema = z.object({
  templateId: z.string(),
  durationSeconds: z.coerce.number().int().min(1).max(300),
});

export async function submitExplainerRenderAction(
  _prev: ExplainerActionState,
  formData: FormData,
): Promise<ExplainerActionState> {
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

  const template = getTemplate(parsed.data.templateId as TemplateId);
  if (!template) {
    return { error: "Unknown template." };
  }

  // Collect template field values from form
  const values: Record<string, string> = {};
  for (const field of template.fields) {
    const val = formData.get(`field_${field.key}`);
    values[field.key] = typeof val === "string" ? val : field.defaultValue;
  }

  const html = renderTemplate(template.id, values);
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

    revalidatePath("/explainer");
    return { ok: true, jobId: job.id };
  } catch (err) {
    console.error("[Explainer] submit error:", err);
    return { error: "Failed to queue render. Try again." };
  }
}

const styleSchema = z.object({
  styleId: z.string().min(1).max(80),
  aspect: z.enum(["16:9", "9:16"]),
  durationSeconds: z.coerce.number().int().min(1).max(300),
});

export interface ExplainerStyleActionState {
  ok?: boolean;
  error?: string;
  jobId?: string;
}

/**
 * Queues one Explainer Video style render. The stored scene is a tiny capture
 * document; the existing browser-renderer worker detects the marker and renders
 * the vendored style demo with its deterministic seekTo protocol.
 */
export async function submitExplainerStyleRenderAction(
  _prev: ExplainerStyleActionState,
  formData: FormData,
): Promise<ExplainerStyleActionState> {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) {
    return { error: "Sign in to create renders." };
  }
  if (!hasRoleAtLeast(workspace.role, "member")) {
    return { error: "You need member access to create renders." };
  }
  const parsed = styleSchema.safeParse({
    styleId: formData.get("styleId"),
    aspect: formData.get("aspect"),
    durationSeconds: formData.get("durationSeconds"),
  });
  if (!parsed.success) return { error: "Invalid style selection." };
  const style = getExplainerStyle(parsed.data.styleId);
  if (!style) return { error: "Unknown Explainer Video style." };
  const width = parsed.data.aspect === "9:16" ? 1080 : 1920;
  const height = parsed.data.aspect === "9:16" ? 1920 : 1080;
  const durationSeconds = Math.min(parsed.data.durationSeconds, 300);
  try {
    const built = buildExplainerSceneHtml({
      styleId: style.id,
      aspect: parsed.data.aspect,
      durationSeconds,
    });
    const db = await createClient();
    const job = await createBrowserRenderJob(db, {
      workspaceId: workspace.id,
      sceneHtml: built.html,
      width,
      height,
      fps: style.fps,
      durationInFrames: Math.max(1, Math.round(durationSeconds * style.fps)),
    });
    revalidatePath("/explainer");
    return { ok: true, jobId: job.id };
  } catch (err) {
    console.error("[Explainer] style render submit error:", err);
    return { error: "Failed to queue render. Try again." };
  }
}
