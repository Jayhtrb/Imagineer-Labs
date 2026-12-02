import type { Metadata } from "next";
import { Users } from "lucide-react";
import { hasRoleAtLeast } from "@imagineer/shared";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listInvites } from "@/lib/workspace/service";
import { InviteForm } from "./_components/invite-form";
import { InvitesList } from "./_components/invites-list";
import { MemberRow } from "./_components/member-row";

export const metadata: Metadata = { title: "Team" };

export default async function TeamPage() {
  const viewer = await getViewerContext();
  const ws = viewer.activeWorkspace;
  const canManage = ws ? hasRoleAtLeast(ws.role, "admin") : false;

  let members: { user_id: string; role: string; name: string }[] = [];
  let invites: Awaited<ReturnType<typeof listInvites>> = [];

  if (ws) {
    const supabase = await createClient();
    const { data: rows } = await supabase
      .from("workspace_members")
      .select("user_id, role")
      .eq("workspace_id", ws.id)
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

    invites = await listInvites(supabase, ws.id);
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
        <div className="flex flex-col gap-6">
          {canManage && (
            <Card>
              <CardHeader>
                <CardTitle>Invite teammates</CardTitle>
                <CardDescription>Invitations expire after 7 days.</CardDescription>
              </CardHeader>
              <CardContent>
                <InviteForm />
              </CardContent>
            </Card>
          )}

          {invites.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Pending invites</CardTitle>
                <CardDescription>Share the link, or revoke an invitation.</CardDescription>
              </CardHeader>
              <InvitesList invites={invites} canManage={canManage} />
            </Card>
          )}

          <Card>
            <ul className="divide-y divide-border">
              {members.map((member) => (
                <MemberRow
                  key={member.user_id}
                  member={member}
                  canManage={canManage}
                  isSelf={member.user_id === viewer.user?.id}
                />
              ))}
            </ul>
          </Card>
        </div>
      )}
    </>
  );
}
