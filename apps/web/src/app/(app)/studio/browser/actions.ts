"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { BrowserStudioAgentError, runBrowserStudioAgent } from "@/lib/browser-studio/agent";
import { handoffStudioProjectToProduction } from "@/lib/browser-studio/handoff";
import {
  createFreshStudioProject,
  createStudioProjectFromTemplate,
  duplicateStudioProject,
  getStudioProject,
  getStudioVersion,
  inspectStudioVersion,
  renderStudioVersionClip,
  saveManualStudioVersion,
  setStudioControlMode,
} from "@/lib/browser-studio/service";
import { BrowserStudioError } from "@/lib/browser-studio/types";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

export interface StudioActionState {
  ok?: boolean;
  error?: string;
  message?: string;
  projectId?: string;
  versionId?: string;
  runId?: string;
  report?: string;
  diagnostics?: Record<string, unknown> | null;
  clipPath?: string | null;
  clipProbe?: Record<string, unknown> | null;
}

async function requireMember() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) return { error: "Sign in to use AI Browser Studio." as const };
  if (!hasRoleAtLeast(workspace.role, "member")) {
    return { error: "You need member access to use AI Browser Studio." as const };
  }
  const db = await createClient();
  return { db, workspace, user: viewer.user };
}

function errorMessage(error: unknown): string {
  if (error instanceof BrowserStudioError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

function revalidateStudio(projectId?: string) {
  revalidatePath("/studio/browser");
  if (projectId) revalidatePath(`/studio/browser/${projectId}`);
}

// ─── Project creation ────────────────────────────────────────────────────────

const templateSchema = z.object({
  templateId: z.string().min(1).max(60),
  name: z.string().trim().min(1).max(120),
  durationSeconds: z.coerce.number().min(1).max(60).optional(),
});

export async function createTemplateProjectAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = templateSchema.safeParse({
    templateId: formData.get("templateId"),
    name: formData.get("name"),
    durationSeconds: formData.get("durationSeconds") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid project data." };
  try {
    const created = await createStudioProjectFromTemplate(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      name: parsed.data.name,
      templateId: parsed.data.templateId,
      durationSeconds: parsed.data.durationSeconds,
      queuePreview: true,
    });
    revalidateStudio(created.projectId);
    return {
      ok: true,
      projectId: created.projectId,
      versionId: created.versionId,
      message: "Project created from template.",
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

const blankSchema = z.object({
  name: z.string().trim().min(1).max(120),
  brief: z.string().max(2000).optional(),
});

export async function createBlankProjectAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = blankSchema.safeParse({
    name: formData.get("name"),
    brief: formData.get("brief") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid project data." };
  try {
    const created = await createFreshStudioProject(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      name: parsed.data.name,
      brief: parsed.data.brief,
      queuePreview: true,
    });
    revalidateStudio(created.projectId);
    return {
      ok: true,
      projectId: created.projectId,
      versionId: created.versionId,
      message: "Blank project created.",
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

const aiGenerateSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(8, "Describe the animation you want in at least a few words.")
    .max(2000),
  kind: z.string().max(60).optional(),
  name: z.string().trim().max(120).optional(),
  durationSeconds: z.coerce.number().min(1).max(60).optional(),
  renderFinal: z.boolean().optional(),
});

export async function generateAiProjectAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = aiGenerateSchema.safeParse({
    prompt: formData.get("prompt"),
    kind: formData.get("kind") || undefined,
    name: formData.get("name") || undefined,
    durationSeconds: formData.get("durationSeconds") || undefined,
    renderFinal: formData.get("renderFinal") === "off" ? false : true,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid brief." };
  try {
    const result = await runBrowserStudioAgent(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      mode: "generate",
      prompt: parsed.data.prompt,
      kind: parsed.data.kind,
      titleHint: parsed.data.name,
      durationSeconds: parsed.data.durationSeconds,
      maxRepairs: 2,
      renderFinal: parsed.data.renderFinal !== false,
    });
    revalidateStudio(result.projectId);
    return {
      ok: true,
      projectId: result.projectId,
      versionId: result.versionId,
      report: result.report,
      diagnostics: result.diagnostics as unknown as Record<string, unknown>,
      message: result.renderedClip
        ? "AI Autopilot created, inspected, repaired and rendered the scene."
        : "AI Autopilot created and inspected the scene.",
    };
  } catch (error) {
    if (error instanceof BrowserStudioAgentError) {
      revalidateStudio(error.result.projectId);
      return {
        error: error.message,
        projectId: error.result.projectId,
        report: error.result.report,
        diagnostics: error.result.diagnostics as unknown as Record<string, unknown> | null,
      };
    }
    return { error: errorMessage(error) };
  }
}

const duplicateSchema = z.object({ projectId: z.uuid() });

export async function duplicateStudioProjectAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = duplicateSchema.safeParse({ projectId: formData.get("projectId") });
  if (!parsed.success) return { error: "Invalid project." };
  try {
    const result = await duplicateStudioProject(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      projectId: parsed.data.projectId,
    });
    revalidateStudio(result.projectId);
    return {
      ok: true,
      projectId: result.projectId,
      versionId: result.versionId ?? undefined,
      message: "Project duplicated.",
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

// ─── Editor actions ──────────────────────────────────────────────────────────

const modeSchema = z.object({
  projectId: z.uuid(),
  mode: z.enum(["ai", "manual"]),
});

export async function setStudioModeAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = modeSchema.safeParse({
    projectId: formData.get("projectId"),
    mode: formData.get("mode"),
  });
  if (!parsed.success) return { error: "Invalid mode." };
  try {
    await setStudioControlMode(auth.db, {
      workspaceId: auth.workspace.id,
      projectId: parsed.data.projectId,
      mode: parsed.data.mode,
    });
    revalidateStudio(parsed.data.projectId);
    return {
      ok: true,
      message: parsed.data.mode === "ai" ? "AI control enabled." : "Manual control enabled.",
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

const saveSchema = z.object({
  projectId: z.uuid(),
  parentVersionId: z.string().uuid().optional().or(z.literal("")),
  title: z.string().max(200).optional(),
  subtitle: z.string().max(400).optional(),
  html: z.string().max(400_000),
  css: z.string().max(400_000),
  js: z.string().max(600_000),
  label: z.string().max(160).optional(),
  packages: z
    .array(z.enum(["gsap", "three", "react", "pixi", "anime"]))
    .max(5)
    .default([]),
});

export async function saveManualVersionAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = saveSchema.safeParse({
    projectId: formData.get("projectId"),
    parentVersionId: formData.get("parentVersionId") || undefined,
    title: formData.get("title") || undefined,
    subtitle: formData.get("subtitle") || undefined,
    html: formData.get("html"),
    css: formData.get("css"),
    js: formData.get("js"),
    label: formData.get("label") || undefined,
    packages: formData.getAll("packages"),
  });
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Invalid project files." };
  try {
    const version = await saveManualStudioVersion(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      projectId: parsed.data.projectId,
      parentVersionId: parsed.data.parentVersionId || null,
      title: parsed.data.title,
      subtitle: parsed.data.subtitle,
      files: { html: parsed.data.html, css: parsed.data.css, js: parsed.data.js },
      label: parsed.data.label,
      packages: parsed.data.packages,
    });
    revalidateStudio(parsed.data.projectId);
    return {
      ok: true,
      projectId: parsed.data.projectId,
      versionId: version.id,
      message: `Saved version ${version.version_number}. Preview queued.`,
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

const aiEditSchema = z.object({
  projectId: z.uuid(),
  prompt: z.string().trim().min(4, "Describe the change you want.").max(1500),
  baseVersionId: z.string().uuid().optional().or(z.literal("")),
});

export async function aiEditProjectAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = aiEditSchema.safeParse({
    projectId: formData.get("projectId"),
    prompt: formData.get("prompt"),
    baseVersionId: formData.get("baseVersionId") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid AI request." };
  try {
    const bundle = await getStudioProject(auth.db, auth.workspace.id, parsed.data.projectId);
    if (!bundle) return { error: "Project not found." };
    if (bundle.project.control_mode !== "ai") {
      return {
        error:
          "This project is under manual control. Switch it to AI control before requesting AI changes.",
      };
    }
    const result = await runBrowserStudioAgent(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      mode: "edit",
      projectId: parsed.data.projectId,
      baseVersionId: parsed.data.baseVersionId || null,
      prompt: parsed.data.prompt,
      maxRepairs: 2,
      renderFinal: false,
    });
    revalidateStudio(parsed.data.projectId);
    return {
      ok: true,
      projectId: result.projectId,
      versionId: result.versionId,
      report: result.report,
      diagnostics: result.diagnostics as unknown as Record<string, unknown>,
      message: `AI updated the scene (${result.inspections} inspection(s), ${result.repairs} repair(s)).`,
    };
  } catch (error) {
    if (error instanceof BrowserStudioAgentError) {
      revalidateStudio(parsed.data.projectId);
      return {
        error: error.message,
        projectId: error.result.projectId,
        report: error.result.report,
        diagnostics: error.result.diagnostics as unknown as Record<string, unknown> | null,
      };
    }
    return { error: errorMessage(error) };
  }
}

const inspectSchema = z.object({
  projectId: z.uuid(),
  versionId: z.uuid(),
});

export async function inspectVersionAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = inspectSchema.safeParse({
    projectId: formData.get("projectId"),
    versionId: formData.get("versionId"),
  });
  if (!parsed.success) return { error: "Invalid version." };
  try {
    const result = await inspectStudioVersion(auth.db, {
      workspaceId: auth.workspace.id,
      versionId: parsed.data.versionId,
      force: true,
    });
    revalidateStudio(parsed.data.projectId);
    const d = result.diagnostics;
    const passed = d.ok === true;
    return {
      ok: passed,
      projectId: parsed.data.projectId,
      versionId: parsed.data.versionId,
      diagnostics: d as unknown as Record<string, unknown>,
      clipPath: result.storagePath,
      message: passed
        ? `Preview captured: non-blank, no runtime errors (mean luma ${Number(d.meanLuma ?? 0).toFixed(1)}, stddev ${Number(d.lumaStdDev ?? 0).toFixed(1)}).`
        : `Preview captured with defects: ${d.nonBlank === false ? "blank frame" : ""}${Array.isArray(d.pageErrors) && d.pageErrors.length ? `; ${d.pageErrors.slice(0, 2).join(" | ")}` : ""}${d.runtimeError ? `; ${String(d.runtimeError).slice(0, 200)}` : ""}`,
      error: passed
        ? undefined
        : "The preview did not pass inspection. Check the IDE/console errors and capture again.",
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

export async function renderVersionClipAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = inspectSchema.safeParse({
    projectId: formData.get("projectId"),
    versionId: formData.get("versionId"),
  });
  if (!parsed.success) return { error: "Invalid version." };
  try {
    const result = await renderStudioVersionClip(auth.db, {
      workspaceId: auth.workspace.id,
      versionId: parsed.data.versionId,
      force: true,
    });
    const found = await getStudioVersion(auth.db, auth.workspace.id, parsed.data.versionId);
    if (found && found.version.clip_status === "done") {
      // Mark the project ready only after a validated clip exists; the
      // orchestrator/capability still performs its own independent validation.
      await auth.db
        .from("browser_studio_projects")
        .update({ status: "ready" })
        .eq("id", parsed.data.projectId)
        .eq("workspace_id", auth.workspace.id);
    }
    revalidateStudio(parsed.data.projectId);
    return {
      ok: true,
      projectId: parsed.data.projectId,
      versionId: parsed.data.versionId,
      clipPath: result.storagePath,
      clipProbe: result.mediaProbe,
      message: `Rendered and validated clip (${Number(result.mediaProbe.durationSeconds ?? 0).toFixed(3)}s, ${Number(result.mediaProbe.width ?? 0)}x${Number(result.mediaProbe.height ?? 0)} @ ${Number(result.mediaProbe.fps ?? 0)}fps).`,
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

const handoffSchema = z.object({
  projectId: z.uuid(),
  versionId: z.string().uuid().optional().or(z.literal("")),
});

export async function handoffStudioProjectAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  const auth = await requireMember();
  if ("error" in auth) return { error: auth.error };
  const parsed = handoffSchema.safeParse({
    projectId: formData.get("projectId"),
    versionId: formData.get("versionId") || undefined,
  });
  if (!parsed.success) return { error: "Invalid project." };
  try {
    const result = await handoffStudioProjectToProduction(auth.db, {
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      projectId: parsed.data.projectId,
      versionId: parsed.data.versionId || null,
      budget: { maxCostUsd: 50, allowUnknownCosts: true },
      inspect: true,
    });
    revalidateStudio(parsed.data.projectId);
    revalidatePath("/productions");
    revalidatePath(`/productions/${result.runId}`);
    return {
      ok: true,
      projectId: parsed.data.projectId,
      versionId: result.versionId,
      runId: result.runId,
      message:
        "Handed off to Autopilot. The production is planned and queued; open the run to follow progress toward AWAITING REVIEW.",
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}
