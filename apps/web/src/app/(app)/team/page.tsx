import type { Metadata } from "next";
import { Users } from "lucide-react";
import { ROLE_LABELS, isWorkspaceRole } from "@imagineer/shared";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

export const metadata: Metadata = { title: "Team" };

export default async function TeamPage() {
  const viewer = await getViewerContext();
  let members: { user_id: string; role: string; name: string }[] = [];

  if (viewer.activeWorkspace) {
    const supabase = await createClient();
    const { data: rows } = await supabase
      .from("workspace_members")
      .select("user_id, role")
      .eq("workspace_id", viewer.activeWorkspace.id)
      .order("created_at", { ascending: true });

    const ids = (rows ?? []).map((row) => row.user_id);
    const { data: profiles } = ids.length
      ? await supabase.from("profiles").select("id, full_name").in("id", ids)
      : { data: [] };
    const names = new Map((profiles ?? []).map((p) => [p.id, p.full_name]));

    members = (rows ?? []).map((row) => ({
      user_id: row.user_id,
      role: row.role,
      name: names.get(row.user_id) || "Unnamed member",
    }));
  }

  return (
    <>
      <PageHeader title="Team" description="People with access to this workspace." />
      {members.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No members to show"
          description="Sign in with Supabase configured to see your workspace roster."
        />
      ) : (
        <Card>
          <ul className="divide-y divide-border">
            {members.map((member) => (
              <li
                key={member.user_id}
                className="flex items-center justify-between gap-4 px-5 py-4"
              >
                <span className="truncate font-medium">
                  {member.name}
                  {member.user_id === viewer.user?.id && (
                    <span className="ml-2 text-xs text-subtle">(you)</span>
                  )}
                </span>
                <Badge tone={member.role === "owner" ? "orange" : "purple"}>
                  {isWorkspaceRole(member.role) ? ROLE_LABELS[member.role] : member.role}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
