"use server";

import "server-only";

import { hasRoleAtLeast, type WorkspaceRole } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  changeMemberRole,
  inviteMember,
  removeMember,
  revokeInvite,
  WorkspaceError,
} from "@/lib/workspace/service";

/**
 * Team management mutations. Each action re-authenticates, takes the workspace
 * from the session and requires admin access. Role checks are duplicated for a
 * friendly message and enforced again by RLS.
 */

export interface TeamActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  nonce?: number;
}

/** Roles an admin may assign (owners are never assignable through these forms). */
const MANAGEABLE_ROLES = ["viewer", "member", "admin"] as const;

async function requireAdmin() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace)
    throw new WorkspaceError("Sign in to manage your team.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, "admin"))
    throw new WorkspaceError("Only admins can manage team members.", "forbidden");
  return workspace;
}

function failure(error: unknown): TeamActionState {
  if (error instanceof WorkspaceError)
    return { ok: false, error: error.message, nonce: Date.now() };
  console.error("[team] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

const isManageableRole = (role: string): role is WorkspaceRole =>
  (MANAGEABLE_ROLES as readonly string[]).includes(role);

export async function inviteMemberAction(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  try {
    const workspace = await requireAdmin();
    const email = z.email("Enter a valid email address.").safeParse(field(formData, "email"));
    if (!email.success)
      return { ok: false, error: email.error.issues[0]?.message, nonce: Date.now() };
    const role = field(formData, "role") || "member";
    if (!isManageableRole(role))
      return { ok: false, error: "Choose a valid role.", nonce: Date.now() };

    await inviteMember(await createClient(), workspace.id, { email: email.data, role });
    revalidatePath("/team");
    return { ok: true, message: `Invitation sent to ${email.data}.`, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function revokeInviteAction(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  try {
    const workspace = await requireAdmin();
    const id = field(formData, "id");
    if (!z.uuid().safeParse(id).success)
      return { ok: false, error: "Unknown invitation.", nonce: Date.now() };

    await revokeInvite(await createClient(), workspace.id, id);
    revalidatePath("/team");
    return { ok: true, message: "Invitation revoked.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function removeMemberAction(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  try {
    const workspace = await requireAdmin();
    const userId = field(formData, "userId");
    if (!z.uuid().safeParse(userId).success)
      return { ok: false, error: "Unknown member.", nonce: Date.now() };

    await removeMember(await createClient(), workspace.id, userId);
    revalidatePath("/team");
    return { ok: true, message: "Member removed.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function changeMemberRoleAction(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  try {
    const workspace = await requireAdmin();
    const userId = field(formData, "userId");
    const role = field(formData, "role");
    if (!z.uuid().safeParse(userId).success)
      return { ok: false, error: "Unknown member.", nonce: Date.now() };
    if (!isManageableRole(role))
      return { ok: false, error: "Choose a valid role.", nonce: Date.now() };

    await changeMemberRole(await createClient(), workspace.id, userId, role);
    revalidatePath("/team");
    return { ok: true, message: "Role updated.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}
