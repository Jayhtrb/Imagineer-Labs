import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/page-header";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listBrowserRenderJobs } from "@/lib/browser-render/service";
import { TEMPLATES } from "@/lib/browser-render/explainer-templates";
import { ExplainerStudio } from "./_components/explainer-studio";
import { ExplainerJobList } from "./_components/explainer-job-list";

export const metadata: Metadata = { title: "Explainer Studio" };

export default async function ExplainerPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;

  const jobs = workspace
    ? await listBrowserRenderJobs(await createClient(), workspace.id, 10)
    : [];

  const hasActive = jobs.some((j) => j.status === "queued" || j.status === "rendering");

  return (
    <>
      <PageHeader
        title="Explainer Studio"
        description="Pick a template, fill in your content, and render an animated explainer video."
      />

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_380px]">
        <ExplainerStudio templates={TEMPLATES} />

        <aside className="flex flex-col gap-4">
          <h2 className="text-sm font-semibold text-muted uppercase tracking-wider px-1">
            Recent Renders
          </h2>
          <ExplainerJobList jobs={jobs} pollActive={hasActive} />
        </aside>
      </div>
    </>
  );
}
