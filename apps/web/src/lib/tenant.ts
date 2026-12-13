import "server-only";

import { cookies } from "next/headers";
import { connection } from "next/server";
import { cache } from "react";
import { isWorkspaceRole, type WorkspaceRole } from "@imagineer/shared";
import { isSupabaseConfigured } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";

export const ACTIVE_WORKSPACE_COOKIE = "il_active_workspace";

export interface ViewerWorkspace {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
}

export interface ViewerContext {
  configured: boolean;
  user: { id: string; email: string | null; name: string } | null;
  workspaces: ViewerWorkspace[];
  activeWorkspace: ViewerWorkspace | null;
}

const UNCONFIGURED: ViewerContext = {
  configured: false,
  user: null,
  workspaces: [],
  activeWorkspace: null,
};

/**
 * Resolves the signed-in user, their workspaces and the active tenant.
 * Cached per request. All queries run under the user's JWT, so RLS applies.
 */
export const getViewerContext = cache(async (): Promise<ViewerContext> => {
  // Tenant data is per-user: always render at request time, never prerender.
  await connection();
  if (!isSupabaseConfigured()) return UNCONFIGURED;

  const supabase = await createClient();
  const authResult = await supabase.auth.getUser();
  const user = authResult.data?.user ?? null;

  if (!user) return { ...UNCONFIGURED, configured: true };

  const [{ data: profile }, { data: memberships }] = await Promise.all([
    supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
    supabase
      .from("workspace_members")
      .select("role, workspaces(id, name, slug)")
      .eq("user_id", user.id)
      .order("created_at", { ascending: true }),
  ]);

  const workspaces: ViewerWorkspace[] = (memberships ?? []).flatMap((m) => {
    const ws = m.workspaces as unknown as { id: string; name: string; slug: string } | null;
    return ws && isWorkspaceRole(m.role) ? [{ ...ws, role: m.role }] : [];
  });

  const preferredId = (await cookies()).get(ACTIVE_WORKSPACE_COOKIE)?.value;
  const activeWorkspace = workspaces.find((ws) => ws.id === preferredId) ?? workspaces[0] ?? null;

  return {
    configured: true,
    user: {
      id: user.id,
      email: user.email ?? null,
      name: profile?.full_name || user.email?.split("@")[0] || "Creator",
    },
    workspaces,
    activeWorkspace,
  };
});
