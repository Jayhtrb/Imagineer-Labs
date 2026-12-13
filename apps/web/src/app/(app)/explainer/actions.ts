"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createBrowserRenderJob } from "@/lib/browser-render/service";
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
