"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { ACTIVE_WORKSPACE_COOKIE, getViewerContext } from "@/lib/tenant";
import { createWorkspace, renameWorkspace, WorkspaceError } from "@/lib/workspace/service";

/**
 * Workspace & account settings mutations. Each action re-authenticates and
 * takes the workspace from the session, never from the client. Role checks are
 * duplicated here for friendly errors and enforced again by RLS.
 */

export interface SettingsActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  nonce?: number;
}

async function requireViewer() {
  const viewer = await getViewerContext();
  if (!viewer.user) throw new WorkspaceError("Sign in to manage settings.", "forbidden");
  return viewer;
}

function failure(error: unknown): SettingsActionState {
  if (error instanceof WorkspaceError)
    return { ok: false, error: error.message, nonce: Date.now() };
  if (
    error &&
    typeof error === "object" &&
    "digest" in error &&
    String(error.digest).startsWith("NEXT_REDIRECT")
  )
    throw error;
  console.error("[settings] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

export async function renameWorkspaceAction(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  try {
    const viewer = await requireViewer();
    const workspace = viewer.activeWorkspace;
    if (!workspace) throw new WorkspaceError("No active workspace to rename.", "forbidden");
    if (!hasRoleAtLeast(workspace.role, "admin"))
      throw new WorkspaceError("Only admins can rename this workspace.", "forbidden");

    const parsed = z
      .object({ name: z.string().trim().min(1, "Enter a workspace name.").max(80) })
      .safeParse({ name: field(formData, "name") });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };

    await renameWorkspace(await createClient(), workspace.id, parsed.data.name);
    revalidatePath("/settings");
    revalidatePath("/", "layout");
    return { ok: true, message: "Workspace renamed.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function createWorkspaceAction(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  let workspaceId: string;
  try {
    await requireViewer();
    const parsed = z
      .object({ name: z.string().trim().min(1, "Enter a workspace name.").max(80) })
      .safeParse({ name: field(formData, "name") });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };

    const created = await createWorkspace(await createClient(), parsed.data.name);
    workspaceId = created.id;
  } catch (error) {
    return failure(error);
  }

  const cookieStore = await cookies();
  cookieStore.set(ACTIVE_WORKSPACE_COOKIE, workspaceId, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });
  revalidatePath("/", "layout");
  redirect("/dashboard");
}

export async function updateProfileAction(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  try {
    const viewer = await requireViewer();
    const user = viewer.user;
    if (!user) throw new WorkspaceError("Sign in to manage settings.", "forbidden");
    const parsed = z
      .object({ fullName: z.string().trim().min(1, "Enter your name.").max(120) })
      .safeParse({ fullName: field(formData, "fullName") });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };

    const db = await createClient();
    const { error } = await db
      .from("profiles")
      .update({ full_name: parsed.data.fullName })
      .eq("id", user.id);
    if (error) throw new WorkspaceError("Could not update your profile.", "unknown");

    revalidatePath("/settings");
    revalidatePath("/", "layout");
    return { ok: true, message: "Profile updated.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function changePasswordAction(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  try {
    await requireViewer();
    const password = field(formData, "password");
    const confirm = field(formData, "confirm");
    if (password.length < 8)
      return { ok: false, error: "Use at least 8 characters.", nonce: Date.now() };
    if (password !== confirm)
      return { ok: false, error: "The passwords don't match.", nonce: Date.now() };

    const db = await createClient();
    const { error } = await db.auth.updateUser({ password });
    if (error)
      return {
        ok: false,
        error: error.message.slice(0, 300) || "Could not update the password.",
        nonce: Date.now(),
      };
    return {
      ok: true,
      message: "Password updated. Use the new one next time you sign in.",
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}
