import "server-only";

import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { isWorkspaceRole, type WorkspaceRole } from "@imagineer/shared";

/**
 * Workspace & team data access. Every function takes a caller-session
 * Supabase client, so RLS (and the role checks inside the RPCs / triggers)
 * remains the authorization boundary. Role gating (e.g. "admin") is enforced
 * by the server actions that call into this layer and reinforced by RLS.
 */

export type DB = SupabaseClient<Database>;

export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly code: "forbidden" | "not_found" | "invalid" | "conflict" | "unknown",
  ) {
    super(message);
    this.name = "WorkspaceError";
  }
}

function fromDbError(error: { code?: string; message?: string } | null): WorkspaceError {
  switch (error?.code) {
    case "42501":
      return new WorkspaceError(
        "You don't have permission to do that in this workspace.",
        "forbidden",
      );
    case "23505":
      return new WorkspaceError("A workspace with that name or slug already exists.", "conflict");
    case "23514":
      return new WorkspaceError(
        error.message?.startsWith("A workspace must keep at least one owner")
          ? "A workspace must keep at least one owner."
          : "That change isn't allowed.",
        "invalid",
      );
    case "P0002":
    case "PGRST116":
      return new WorkspaceError("That item no longer exists.", "not_found");
    default:
      return new WorkspaceError("Something went wrong. Please try again.", "unknown");
  }
}

const slug = (value: string) =>
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

export interface WorkspaceRecord {
  id: string;
  name: string;
  slug: string;
}

/** Renames a workspace (admins and owners; RLS enforces the actual rule). */
export async function renameWorkspace(db: DB, workspaceId: string, name: string): Promise<void> {
  const { data, error } = await db
    .from("workspaces")
    .update({ name })
    .eq("id", workspaceId)
    .select("id")
    .single();
  if (error) throw fromDbError(error);
  if (!data) throw new WorkspaceError("That workspace no longer exists.", "not_found");
}

/** Creates a workspace (the caller becomes its owner via the RPC). */
export async function createWorkspace(
  db: DB,
  name: string,
  requestedSlug?: string,
): Promise<WorkspaceRecord> {
  const resolvedSlug = slug(requestedSlug || name) || `ws-${randomBytes(8).toString("hex")}`;
  const { data, error } = await db.rpc("create_workspace", {
    workspace_name: name,
    workspace_slug: resolvedSlug,
  });
  if (error) throw fromDbError(error);
  if (!data) throw new WorkspaceError("Could not create the workspace.", "unknown");
  return { id: data.id, name: data.name, slug: data.slug };
}

export interface InviteRecord {
  id: string;
  email: string;
  role: WorkspaceRole;
  token: string;
  expiresAt: string;
  createdAt: string;
}

/** Creates a 7-day, one-time email invite and returns its id + token for the link. */
export async function inviteMember(
  db: DB,
  workspaceId: string,
  input: { email: string; role: WorkspaceRole },
): Promise<{ id: string; token: string }> {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await db
    .from("workspace_invites")
    .insert({
      workspace_id: workspaceId,
      email: input.email,
      role: input.role,
      token,
      expires_at: expiresAt,
    })
    .select("id, token")
    .single();
  if (error) throw fromDbError(error);
  return { id: data.id, token: data.token };
}

/** Lists pending (not yet accepted) invites for a workspace. */
export async function listInvites(db: DB, workspaceId: string): Promise<InviteRecord[]> {
  const { data, error } = await db
    .from("workspace_invites")
    .select("id, email, role, token, expires_at, created_at")
    .eq("workspace_id", workspaceId)
    .is("accepted_at", null)
    .order("created_at", { ascending: true });
  if (error) throw fromDbError(error);
  return (data ?? []).map((row) => ({
    id: row.id,
    email: row.email,
    role: isWorkspaceRole(row.role) ? row.role : "member",
    token: row.token,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }));
}

export async function revokeInvite(db: DB, workspaceId: string, id: string): Promise<void> {
  const { data, error } = await db
    .from("workspace_invites")
    .delete()
    .eq("id", id)
    .eq("workspace_id", workspaceId)
    .select("id");
  if (error) throw fromDbError(error);
  if (!data?.length) throw new WorkspaceError("That invite no longer exists.", "not_found");
}

/**
 * Removes a member. Removing the last owner is rejected by the database
 * trigger (errcode 23514), which is translated into a friendly error.
 */
export async function removeMember(db: DB, workspaceId: string, userId: string): Promise<void> {
  const { data, error } = await db
    .from("workspace_members")
    .delete()
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .select("user_id");
  if (error) throw fromDbError(error);
  if (!data?.length) throw new WorkspaceError("That member no longer exists.", "not_found");
}

export async function changeMemberRole(
  db: DB,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Promise<void> {
  const { data, error } = await db
    .from("workspace_members")
    .update({ role })
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .select("user_id")
    .single();
  if (error) throw fromDbError(error);
  if (!data) throw new WorkspaceError("That member no longer exists.", "not_found");
}

export { slug as workspaceSlug };
