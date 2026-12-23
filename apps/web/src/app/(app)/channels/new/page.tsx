import type { Metadata } from "next";
import { channelProfileContentSchema } from "@imagineer/production";
import { PageHeader } from "@/components/shell/page-header";
import { getChannelProfile } from "@/lib/production/profiles";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { ChannelProfileForm } from "../_components/channel-profile-form";

export const metadata: Metadata = { title: "New channel profile" };
export const maxDuration = 60;

export default async function NewChannelProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>;
}) {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  const params = await searchParams;
  let source = null;
  if (workspace && params.from) {
    const db = await createClient();
    const profile = await getChannelProfile(db, params.from);
    if (profile && profile.workspaceId === workspace.id) source = profile;
  }
  const defaults = channelProfileContentSchema.parse({});
  return (
    <>
      <PageHeader
        title={source ? `New draft version of ${source.name}` : "New channel profile"}
        description={
          source
            ? `Starts a new draft version from v${source.version}. The approved version stays untouched and active until you approve the new draft.`
            : "Define identity, audience, tone, visual style, narration preferences and production rules. Saved profiles start as drafts and must be approved before a production can use them."
        }
      />
      <div className="max-w-3xl rounded-[24px] p-6 glass">
        <ChannelProfileForm
          fromProfileId={source?.id}
          initialName={source?.name ?? ""}
          initialContent={source?.content ?? defaults}
          submitLabel={source ? "Save new draft version" : "Save draft"}
        />
      </div>
    </>
  );
}
