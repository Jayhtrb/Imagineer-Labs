import type { Metadata } from "next";
import Link from "next/link";
import { Film, Sparkles } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listBrowserRenderJobs } from "@/lib/browser-render/service";
import { CINEMATIC_TEMPLATES as QUICK_TEMPLATES } from "@/lib/browser-render/cinematic-templates";
import {
  CINEMATIC_CAMERA_PRESETS,
  CINEMATIC_QUALITY_PRESETS,
  CINEMATIC_TEMPLATES,
} from "@/lib/cinematic-scene/types";
import { listCinematicScenes, type CinematicSceneView } from "@/lib/cinematic-scene/service";
import { CinematicStudio } from "./_components/cinematic-studio";
import { CinematicJobList } from "./_components/cinematic-job-list";
import { CinematicSceneStudio } from "./_components/cinematic-scene-studio";

export const metadata: Metadata = { title: "Cinematic Studio" };
export const maxDuration = 300;

const QUALITY_OPTIONS = Object.values(CINEMATIC_QUALITY_PRESETS).map((preset) => ({
  id: preset.id,
  label: preset.label,
  description: preset.description,
  landscape: preset.landscape,
  portrait: preset.portrait,
  fps: preset.fps,
  maxDurationSeconds: preset.maxDurationSeconds,
}));

export default async function CinematicPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab: tabParam } = await searchParams;
  const tab = tabParam === "templates" ? "templates" : "studio";
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;

  if (!viewer.user || !workspace) {
    return (
      <>
        <PageHeader title="Cinematic Studio" description="Create cinematic 3D scenes and quick 2D motion pieces." />
        <p className="text-sm text-muted">Sign in to open Cinematic Studio.</p>
      </>
    );
  }

  const db = await createClient();
  const jobs = tab === "templates" ? await listBrowserRenderJobs(db, workspace.id, 10) : [];
  let scenes: CinematicSceneView[] = [];
  let scenesError: string | null = null;
  if (tab === "studio") {
    try {
      scenes = await listCinematicScenes(db, workspace.id, 20);
    } catch (error) {
      console.error("[cinematic] could not load cinematic scenes", error instanceof Error ? error.name : "unknown");
      scenesError = "Saved cinematic scenes could not be loaded right now. You can still start a new scene.";
    }
  }
  const hasActiveJobs = jobs.some((job) => job.status === "queued" || job.status === "rendering");
  const browserEnabled = ["1", "true"].includes(
    process.env.BROWSER_RENDER_ENABLED ?? process.env.BROWSER_RENDERER_ENABLED ?? "",
  );

  return (
    <>
      <PageHeader
        title="Cinematic Studio"
        description="Turn a reference image or idea into a filmic Three.js scene — or spin up a quick 2D cinematic template. Preview live, render on the browser worker, then hand off to production for narration, music and final mix."
      />

      <nav className="mt-5 inline-flex rounded-full border border-border bg-surface-raised p-1 shadow-soft" aria-label="Cinematic Studio modes">
        <Link
          href="/cinematic"
          className={[
            "inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold transition-colors",
            tab === "studio" ? "bg-foreground text-white shadow-sm" : "text-muted hover:text-foreground",
          ].join(" ")}
          aria-current={tab === "studio" ? "page" : undefined}
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Cinematic Scene Studio
        </Link>
        <Link
          href="/cinematic?tab=templates"
          className={[
            "inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold transition-colors",
            tab === "templates" ? "bg-foreground text-white shadow-sm" : "text-muted hover:text-foreground",
          ].join(" ")}
          aria-current={tab === "templates" ? "page" : undefined}
        >
          <Film className="h-4 w-4" aria-hidden="true" />
          Quick 2D Templates
        </Link>
      </nav>

      <div className="mt-6">
        {tab === "templates" ? (
          <div className="grid gap-8 lg:grid-cols-[1fr_380px]">
            <CinematicStudio templates={QUICK_TEMPLATES} />
            <aside className="flex flex-col gap-4">
              <h2 className="px-1 text-sm font-semibold tracking-wider text-muted uppercase">Recent Renders</h2>
              <CinematicJobList jobs={jobs} pollActive={hasActiveJobs} />
            </aside>
          </div>
        ) : (
          <>
            {scenesError && (
              <div className="mb-5 rounded-2xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-800">
                {scenesError}
              </div>
            )}
            <CinematicSceneStudio
              initialScenes={scenes}
              templates={CINEMATIC_TEMPLATES}
              cameraPresets={CINEMATIC_CAMERA_PRESETS}
              qualityOptions={QUALITY_OPTIONS}
              browserEnabled={browserEnabled}
            />
          </>
        )}
      </div>
    </>
  );
}
