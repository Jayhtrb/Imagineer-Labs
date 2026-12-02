"use server";

import "server-only";

import { briefSchema, PLATFORM_IDS, sceneSchema, type PlatformId } from "@imagineer/director";
import { hasRoleAtLeast, type WorkspaceRole } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  approveAndBuild,
  createSession,
  DirectorServiceError,
  modelChainSchema,
  runOperation,
  saveDirectorSettings,
  type DirectorOperation,
  type OperationOutcome,
} from "@/lib/director/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { assertWithinPlan, UsageLimitError } from "@/lib/usage/service";
import { VideoError } from "@/lib/video/service";

/**
 * AI Director actions. Every mutation re-authenticates, takes the workspace
 * from the session (never the client) and carries the version the user was
 * looking at, so concurrent edits never overwrite each other.
 */

export interface DirectorActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  nonce?: number;
}

async function requireRole(role: WorkspaceRole) {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace)
    throw new DirectorServiceError("Sign in to use the AI Director.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, role)) {
    throw new DirectorServiceError(
      role === "admin"
        ? "Only admins can change AI settings."
        : "Viewers can read but not edit. Ask an admin for member access.",
      "forbidden",
    );
  }
  return workspace;
}

function failure(error: unknown): DirectorActionState {
  if (error instanceof UsageLimitError)
    return { ok: false, error: error.message, nonce: Date.now() };
  if (error instanceof DirectorServiceError || error instanceof VideoError)
    return { ok: false, error: error.message, nonce: Date.now() };
  if (
    error &&
    typeof error === "object" &&
    "digest" in error &&
    String(error.digest).startsWith("NEXT_REDIRECT")
  )
    throw error;
  console.error("[director] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

const text = (formData: FormData, name: string) => {
  const v = formData.get(name);
  return typeof v === "string" ? v : "";
};
const optional = (formData: FormData, name: string) => text(formData, name).trim() || undefined;

function describe(outcome: OperationOutcome): string {
  const fell = outcome.model?.attempts.filter((a) => !a.ok) ?? [];
  const via = outcome.model ? ` · ${outcome.model.llm}` : "";
  const fallback = fell.length ? ` (after ${fell.map((a) => a.llm).join(", ")} failed)` : "";
  return `${outcome.summary} — version ${outcome.version.number}${via}${fallback}.`;
}

export async function createSessionAction(
  _prev: DirectorActionState,
  formData: FormData,
): Promise<DirectorActionState> {
  let sessionId: string;
  try {
    const workspace = await requireRole("member");
    const brief = briefSchema.safeParse({
      idea: text(formData, "idea"),
      platform: text(formData, "platform") || "youtube",
      aspect: optional(formData, "aspect"),
      durationSeconds: text(formData, "durationSeconds"),
      tone: optional(formData, "tone"),
      audience: optional(formData, "audience"),
      language: optional(formData, "language"),
      callToAction: optional(formData, "callToAction"),
      brandName: optional(formData, "brandName"),
    });
    if (!brief.success)
      return { ok: false, error: brief.error.issues[0]?.message, nonce: Date.now() };
    const projectId = optional(formData, "projectId");
    if (projectId && !z.uuid().safeParse(projectId).success)
      return { ok: false, error: "Unknown project.", nonce: Date.now() };
    // A session without a project creates one, so it counts against the project limit.
    if (!projectId) await assertWithinPlan(await createClient(), workspace.id, "maxProjects");
    const title = (optional(formData, "title") ?? brief.data.idea.split(/[.!?\n]/)[0]!).slice(
      0,
      120,
    );
    sessionId = await createSession(await createClient(), workspace.id, {
      brief: brief.data,
      projectId,
      projectName: title,
      title,
    });
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/director");
  redirect(`/director/${sessionId}`);
}

/** Operations that call a model and therefore count against the AI generation limit. */
const MODEL_OPERATIONS = new Set<string>([
  "generate_concepts",
  "regenerate_hook",
  "generate_variations",
  "generate_storyboard",
  "regenerate_scene",
  "regenerate_narration",
]);

/** Single entry point for all creative operations (generation, edits, history). */
export async function directorOperationAction(
  _prev: DirectorActionState,
  formData: FormData,
): Promise<DirectorActionState> {
  try {
    const workspace = await requireRole("member");
    const sessionId = text(formData, "sessionId");
    const versionId = text(formData, "versionId");
    if (!z.uuid().safeParse(sessionId).success || !z.uuid().safeParse(versionId).success) {
      return { ok: false, error: "Unknown session.", nonce: Date.now() };
    }
    const op = parseOperation(formData);
    if ("error" in op) return { ok: false, error: op.error, nonce: Date.now() };
    if (MODEL_OPERATIONS.has(op.type)) {
      await assertWithinPlan(await createClient(), workspace.id, "maxAiGenerationsPerMonth");
    }
    const outcome = await runOperation(await createClient(), sessionId, versionId, op);
    revalidatePath(`/director/${sessionId}`);
    return { ok: true, message: describe(outcome), nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

function parseOperation(formData: FormData): DirectorOperation | { error: string } {
  const type = text(formData, "op");
  const instruction = optional(formData, "instruction")?.slice(0, 300);
  switch (type) {
    case "generate_concepts":
    case "generate_storyboard":
    case "fit_duration":
      return { type };
    case "select_hook":
      return { type, conceptId: text(formData, "conceptId"), hookId: text(formData, "hookId") };
    case "edit_hook": {
      const value = text(formData, "text").trim();
      if (!value) return { error: "A hook can't be empty." };
      return {
        type,
        conceptId: text(formData, "conceptId"),
        hookId: text(formData, "hookId"),
        text: value.slice(0, 160),
      };
    }
    case "regenerate_hook":
      return {
        type,
        conceptId: text(formData, "conceptId"),
        hookId: text(formData, "hookId"),
        instruction,
      };
    case "generate_variations": {
      const platforms = formData
        .getAll("platforms")
        .filter(
          (p): p is PlatformId =>
            typeof p === "string" && (PLATFORM_IDS as readonly string[]).includes(p),
        );
      if (!platforms.length) return { error: "Pick at least one platform." };
      return { type, platforms };
    }
    case "apply_variation":
      return { type, variationId: text(formData, "variationId") };
    case "regenerate_scene":
      return { type, sceneId: text(formData, "sceneId"), instruction };
    case "regenerate_narration":
      return { type, sceneId: text(formData, "sceneId"), instruction };
    case "restore":
      return z.uuid().safeParse(text(formData, "restoreVersionId")).success
        ? { type, versionId: text(formData, "restoreVersionId") }
        : { error: "Unknown version." };
    case "set_voice": {
      const connectionId = text(formData, "connectionId");
      const voiceId = text(formData, "voiceId");
      return {
        type,
        speaker: text(formData, "speaker").slice(0, 40),
        voice:
          connectionId && voiceId
            ? {
                connectionId,
                voiceId,
                voiceName: optional(formData, "voiceName"),
                modelId: optional(formData, "modelId"),
              }
            : undefined,
      };
    }
    case "update_brief": {
      const brief = briefSchema.safeParse({
        idea: text(formData, "idea"),
        platform: text(formData, "platform"),
        aspect: optional(formData, "aspect"),
        durationSeconds: text(formData, "durationSeconds"),
        tone: optional(formData, "tone"),
        audience: optional(formData, "audience"),
        language: optional(formData, "language"),
        callToAction: optional(formData, "callToAction"),
        brandName: optional(formData, "brandName"),
      });
      if (!brief.success) return { error: brief.error.issues[0]?.message ?? "Invalid brief." };
      return { type, brief: brief.data, refit: formData.get("refit") === "on" };
    }
    case "update_scene": {
      // Creative Mode edits: every field of the scene is editable as data.
      const items = text(formData, "items")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const narrationText = text(formData, "narrationText").trim();
      const parsed = sceneSchema.safeParse({
        id: text(formData, "sceneId"),
        title: text(formData, "title"),
        purpose: text(formData, "purpose"),
        durationSeconds: text(formData, "durationSeconds"),
        visual: {
          layout: text(formData, "layout"),
          headline: text(formData, "headline"),
          subtext: optional(formData, "subtext"),
          items: items.length ? items : undefined,
          stat: optional(formData, "statValue")
            ? { value: text(formData, "statValue"), label: text(formData, "statLabel") || " " }
            : undefined,
          background: text(formData, "background"),
        },
        animation: { entrance: text(formData, "entrance"), emphasis: text(formData, "emphasis") },
        transition: {
          type: text(formData, "transition"),
          direction: text(formData, "direction") || "left",
          durationSeconds: text(formData, "transitionSeconds") || "0.5",
        },
        narration: narrationText
          ? {
              speaker: text(formData, "speaker") || "Narrator",
              text: narrationText,
              emotion: text(formData, "emotion") || "neutral",
              pace: text(formData, "pace") || "1",
            }
          : null,
        directorNotes: optional(formData, "directorNotes"),
      });
      if (!parsed.success)
        return { error: parsed.error.issues[0]?.message ?? "Some scene fields are invalid." };
      return { type, scene: parsed.data };
    }
    default:
      return { error: "Unknown action." };
  }
}

export async function approveAction(
  _prev: DirectorActionState,
  formData: FormData,
): Promise<DirectorActionState> {
  let target: string;
  try {
    await requireRole("member");
    const sessionId = text(formData, "sessionId");
    const versionId = text(formData, "versionId");
    if (!z.uuid().safeParse(sessionId).success || !z.uuid().safeParse(versionId).success)
      return { ok: false, error: "Unknown session.", nonce: Date.now() };
    if (formData.get("confirm") !== "on")
      return {
        ok: false,
        error: "Confirm that you've reviewed the storyboard.",
        nonce: Date.now(),
      };
    const db = await createClient();
    const outcome = await approveAndBuild(db, sessionId, versionId, {
      generateNarration: formData.get("generateNarration") === "on",
    });
    revalidatePath("/director", "layout");
    revalidatePath("/projects", "layout");
    target = `/projects/${outcome.projectId}/compositions/${outcome.compositionId}?from=director&narrated=${outcome.narration.generated}&skipped=${outcome.narration.skipped.length}&failed=${outcome.narration.failed.length}`;
  } catch (error) {
    return failure(error);
  }
  redirect(target);
}

export async function saveDirectorSettingsAction(
  _prev: DirectorActionState,
  formData: FormData,
): Promise<DirectorActionState> {
  try {
    const workspace = await requireRole("admin");
    const connections = formData.getAll("connectionId").map(String);
    const models = formData.getAll("model").map(String);
    const chain = modelChainSchema.safeParse(
      connections.flatMap((connectionId, i) =>
        connectionId && models[i] ? [{ connectionId, model: models[i] }] : [],
      ),
    );
    if (!chain.success)
      return { ok: false, error: "Choose up to 5 valid models.", nonce: Date.now() };
    const t = text(formData, "temperature").trim();
    const temperature = t === "" ? null : Number(t);
    if (temperature !== null && !(temperature >= 0 && temperature <= 2))
      return { ok: false, error: "Temperature must be between 0 and 2.", nonce: Date.now() };
    await saveDirectorSettings(await createClient(), workspace.id, {
      modelChain: chain.data,
      temperature,
    });
    revalidatePath("/director", "layout");
    return {
      ok: true,
      message: chain.data.length
        ? `Saved ${chain.data.length} model(s) in fallback order.`
        : "Saved. Using automatic model selection.",
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}
