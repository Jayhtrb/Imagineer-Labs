/**
 * Workspace roles, ordered from least to most privileged.
 * Must stay in sync with the `public.workspace_role` enum in
 * `supabase/migrations/*_tenancy_foundation.sql`.
 */
export const WORKSPACE_ROLES = ["viewer", "member", "admin", "owner"] as const;

export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return typeof value === "string" && (WORKSPACE_ROLES as readonly string[]).includes(value);
}

/** Returns true when `role` grants at least the privileges of `required`. */
export function hasRoleAtLeast(role: WorkspaceRole, required: WorkspaceRole): boolean {
  return WORKSPACE_ROLES.indexOf(role) >= WORKSPACE_ROLES.indexOf(required);
}

export const ROLE_LABELS: Record<WorkspaceRole, string> = {
  viewer: "Viewer",
  member: "Member",
  admin: "Admin",
  owner: "Owner",
};
