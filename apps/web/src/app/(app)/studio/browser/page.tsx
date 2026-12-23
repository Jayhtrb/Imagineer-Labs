import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  getStudioProject,
  getStudioSignedUrl,
  listStudioProjects,
  studioTemplates,
} from "@/lib/browser-studio/service";
import { BrowserStudioList } from "./_components/browser-studio-list";

export const metadata: Metadata = { title: "AI Browser Studio" };

export default async function BrowserStudioPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) {
    return (
      <>
        <PageHeader
          title="AI Browser Studio"
          description="Create, preview, edit and render browser-native animations."
        />
        <p className="text-sm text-muted">Sign in to open your Browser Studio workspace.</p>
      </>
    );
  }
  const db = await createClient();
  const projects = await listStudioProjects(db, workspace.id);
  const cards = await Promise.all(
    projects.map(async (project) => {
      const bundle = await getStudioProject(db, workspace.id, project.id);
      const version = bundle?.currentVersion ?? null;
      return {
        id: project.id,
        name: project.name,
        description: project.description,
        kind: project.kind,
        controlMode: project.control_mode,
        status: project.status,
        versionCount: bundle?.versions.length ?? 0,
        versionNumber: version?.version_number ?? 0,
        previewUrl: await getStudioSignedUrl(
          db,
          "browser-renders",
          version?.preview_storage_path ?? null,
          3600,
        ),
        clipUrl: await getStudioSignedUrl(
          db,
          "browser-renders",
          version?.clip_storage_path ?? null,
          3600,
        ),
        updatedAt: project.updated_at,
      };
    }),
  );
  const templates = studioTemplates().map((template) => ({
    id: template.id,
    name: template.name,
    description: template.description,
    category: template.category,
    defaultDurationSeconds: template.defaultDurationSeconds,
  }));
  const browserEnabled = ["1", "true"].includes(
    process.env.BROWSER_RENDER_ENABLED ?? process.env.BROWSER_RENDERER_ENABLED ?? "",
  );

  return (
    <>
      <PageHeader
        title="AI Browser Studio"
        description="Autopilot creates, inspects, repairs and renders browser animations; Interactive Studio lets you preview, edit and hand scenes back to production. Both modes share the same isolated browser-renderer, versioned projects and mixed FFmpeg pipeline."
        actions={
          <Link href="/productions">
            <Button variant="secondary" size="sm">
              Productions
            </Button>
          </Link>
        }
      />

      {!browserEnabled && (
        <div className="mb-6 rounded-2xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          Browser rendering is disabled on this deployment. Set{" "}
          <code>BROWSER_RENDER_ENABLED=true</code> and run the browser-renderer worker to enable
          autopilot, preview and clip rendering.
        </div>
      )}

      <BrowserStudioList templates={templates} projects={cards} />
    </>
  );
}
