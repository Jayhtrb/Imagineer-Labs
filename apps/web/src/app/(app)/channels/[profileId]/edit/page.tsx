import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/shell/page-header";
import { getChannelProfile } from "@/lib/production/profiles";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { ChannelProfileForm } from "../../_components/channel-profile-form";

export const metadata: Metadata = { title: "Edit channel profile" };
export const maxDuration = 60;

export default async function EditChannelProfilePage({
  params,
}: {
  params: Promise<{ profileId: string }>;
}) {
  const { profileId } = await params;
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) notFound();
  const db = await createClient();
  const profile = await getChannelProfile(db, profileId);
  if (!profile || profile.workspaceId !== workspace.id) notFound();
  if (profile.status !== "draft") redirect(`/channels/new?from=${profile.id}`);
  return (
    <>
      <PageHeader
        title={`Edit draft: ${profile.name}`}
        description={`Draft version v${profile.version}. Saving updates only this draft; approved versions are never overwritten. Approve it on the Channels page when it is ready.`}
      />
      <div className="max-w-3xl rounded-[24px] p-6 glass">
        <ChannelProfileForm
          profileId={profile.id}
          initialName={profile.name}
          initialContent={profile.content}
          submitLabel="Save draft"
        />
      </div>
    </>
  );
}
