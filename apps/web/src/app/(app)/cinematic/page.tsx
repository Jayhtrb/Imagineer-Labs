import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/page-header";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listBrowserRenderJobs } from "@/lib/browser-render/service";
import { CINEMATIC_TEMPLATES } from "@/lib/browser-render/cinematic-templates";
import { CinematicStudio } from "./_components/cinematic-studio";
import { CinematicJobList } from "./_components/cinematic-job-list";

export const metadata: Metadata = { title: "Cinematic Studio" };

export default async function CinematicPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;

  const jobs = workspace
    ? await listBrowserRenderJobs(await createClient(), workspace.id, 10)
    : [];

  const hasActive = jobs.some(
    (j) => j.status === "queued" || j.status === "rendering",
  );

  return (
    <>
      <PageHeader
        title="Cinematic Studio"
        description="Compose 3D cinematic scenes — star fields, neon tunnels, particle bursts — and render them to MP4."
      />

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_380px]">
        <CinematicStudio templates={CINEMATIC_TEMPLATES} />

        <aside className="flex flex-col gap-4">
          <h2 className="text-sm font-semibold text-muted uppercase tracking-wider px-1">
            Recent Renders
          </h2>
          <CinematicJobList jobs={jobs} pollActive={hasActive} />
        </aside>
      </div>
    </>
  );
}
