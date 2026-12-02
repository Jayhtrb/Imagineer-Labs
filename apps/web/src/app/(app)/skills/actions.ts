"use server";

import "server-only";

import { hasRoleAtLeast, type WorkspaceRole } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  parseContentJson,
  parseTags,
  skillActionSchema,
  updateSkillSchema,
} from "@/lib/skills/schemas";
import { createSkill, deleteSkill, SkillsError, updateSkill } from "@/lib/skills/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

/**
 * Skill Library actions. Every mutation re-authenticates, takes the workspace
 * from the session (never the client) and relies on RLS as the final boundary.
 */

export interface SkillActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  nonce?: number;
}

async function requireRole(role: WorkspaceRole) {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) throw new SkillsError("Sign in to manage skills.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, role)) {
    throw new SkillsError(
      role === "admin"
        ? "Only admins can delete skills."
        : "Viewers can read but not edit. Ask an admin for member access.",
      "forbidden",
    );
  }
  return workspace;
}

function failure(error: unknown): SkillActionState {
  if (error instanceof SkillsError) return { ok: false, error: error.message, nonce: Date.now() };
  if (
    error &&
    typeof error === "object" &&
    "digest" in error &&
    String(error.digest).startsWith("NEXT_REDIRECT")
  )
    throw error;
  console.error("[skills] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};
const optional = (formData: FormData, name: string) => text(formData, name).trim() || undefined;

function parseInput(formData: FormData) {
  const content = parseContentJson(text(formData, "content"));
  if (!content.ok) return { error: content.error };
  const platform = optional(formData, "platform");
  const parsed = skillActionSchema.safeParse({
    name: text(formData, "name"),
    kind: text(formData, "kind"),
    description: text(formData, "description") || undefined,
    platform: platform ? platform : undefined,
    tags: parseTags(text(formData, "tags")),
    content: content.value,
  });
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Check the skill details." };
  return { value: parsed.data };
}

export async function createSkillAction(
  _prev: SkillActionState,
  formData: FormData,
): Promise<SkillActionState> {
  try {
    const workspace = await requireRole("member");
    const input = parseInput(formData);
    if ("error" in input) return { ok: false, error: input.error, nonce: Date.now() };
    await createSkill(await createClient(), workspace.id, input.value);
    revalidatePath("/skills");
    return { ok: true, message: "Skill created.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function updateSkillAction(
  _prev: SkillActionState,
  formData: FormData,
): Promise<SkillActionState> {
  try {
    const workspace = await requireRole("member");
    const id = text(formData, "id");
    const input = parseInput(formData);
    if (!z.uuid().safeParse(id).success)
      return { ok: false, error: "Unknown skill.", nonce: Date.now() };
    if ("error" in input) return { ok: false, error: input.error, nonce: Date.now() };
    const parsed = updateSkillSchema.safeParse({ id, ...input.value });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };
    await updateSkill(await createClient(), workspace.id, id, input.value);
    revalidatePath("/skills");
    return { ok: true, message: "Skill updated.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function deleteSkillAction(
  _prev: SkillActionState,
  formData: FormData,
): Promise<SkillActionState> {
  try {
    const workspace = await requireRole("admin");
    const id = text(formData, "id");
    if (!z.uuid().safeParse(id).success)
      return { ok: false, error: "Unknown skill.", nonce: Date.now() };
    await deleteSkill(await createClient(), workspace.id, id);
    revalidatePath("/skills");
    return { ok: true, message: "Skill deleted.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}
