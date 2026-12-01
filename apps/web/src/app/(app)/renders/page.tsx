import { hasRoleAtLeast } from "@imagineer/shared";
import { Clapperboard } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { formatRelativeTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listRenderJobs } from "@/lib/video/service";
import { RenderList } from "../projects/_components/render-panel";

export const metadata: Metadata = { title: "Renders" };

export default async function RendersPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  const jobs = workspace
    ? await listRenderJobs(await createClient(), { workspaceId: workspace.id }, 100)
    : [];
  const createdLabels = Object.fromEntries(
    jobs.map((j) => [j.id, `Requested ${formatRelativeTime(j.createdAt).toLowerCase()}`]),
  );

  return (
    <>
      <PageHeader
        title="Renders"
        description="MP4 exports for every composition in this workspace. Downloads use short-lived private links."
      />
      {jobs.length === 0 ? (
        <EmptyState
          icon={Clapperboard}
          title="No renders yet"
          description="Open a composition and choose “Render MP4”."
        />
      ) : (
        <div className="max-w-3xl">
          <RenderList
            jobs={jobs}
            canManage={workspace ? hasRoleAtLeast(workspace.role, "member") : false}
            showComposition
            createdLabels={createdLabels}
          />
        </div>
      )}
    </>
  );
}
