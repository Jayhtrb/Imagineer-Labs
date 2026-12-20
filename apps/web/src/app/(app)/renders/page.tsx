import { hasRoleAtLeast } from "@imagineer/shared";
import { Clapperboard, HardDrive } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { formatRelativeTime } from "@/lib/format";
import { listMediaCleanupItems, type MediaCleanupItem } from "@/lib/media/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listRenderJobs } from "@/lib/video/service";
import { RenderList } from "../projects/_components/render-panel";
import { MediaCleanup } from "./_components/media-cleanup";

export const metadata: Metadata = { title: "Renders & storage" };

export default async function RendersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab: tabParam } = await searchParams;
  const tab = tabParam === "storage" ? "storage" : "renders";
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  const db = workspace ? await createClient() : null;

  const jobs =
    workspace && db && tab === "renders"
      ? await listRenderJobs(db, { workspaceId: workspace.id }, 100)
      : [];
  const createdLabels = Object.fromEntries(
    jobs.map((j) => [j.id, `Requested ${formatRelativeTime(j.createdAt).toLowerCase()}`]),
  );

  let cleanupItems: MediaCleanupItem[] = [];
  let cleanupError: string | null = null;
  if (workspace && db && tab === "storage") {
    try {
      cleanupItems = await listMediaCleanupItems(db, workspace.id);
    } catch (error) {
      console.error(
        "[renders] could not load media cleanup inventory",
        error instanceof Error ? error.name : "unknown",
      );
      cleanupError = "Stored media could not be loaded right now. Try refreshing the page.";
    }
  }

  const canManage = workspace ? hasRoleAtLeast(workspace.role, "member") : false;
  const canDelete = workspace ? hasRoleAtLeast(workspace.role, "admin") : false;

  return (
    <>
      <PageHeader
        title="Renders & storage"
        description="MP4 exports for every composition in this workspace, plus a cleanup view for old rendered videos, studio clips and generated frames. Downloads use short-lived private links."
      />

      <nav
        className="shadow-soft mt-5 inline-flex rounded-full border border-border bg-surface-raised p-1"
        aria-label="Renders and storage"
      >
        <Link
          href="/renders"
          className={[
            "inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold transition-colors",
            tab === "renders"
              ? "bg-foreground text-white shadow-sm"
              : "text-muted hover:text-foreground",
          ].join(" ")}
          aria-current={tab === "renders" ? "page" : undefined}
        >
          <Clapperboard className="h-4 w-4" aria-hidden="true" />
          Renders
        </Link>
        <Link
          href="/renders?tab=storage"
          className={[
            "inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold transition-colors",
            tab === "storage"
              ? "bg-foreground text-white shadow-sm"
              : "text-muted hover:text-foreground",
          ].join(" ")}
          aria-current={tab === "storage" ? "page" : undefined}
        >
          <HardDrive className="h-4 w-4" aria-hidden="true" />
          Storage cleanup
        </Link>
      </nav>

      <div className="mt-6 max-w-4xl">
        {!workspace ? (
          <p className="text-sm text-muted">Sign in to view your renders and stored media.</p>
        ) : tab === "renders" ? (
          jobs.length === 0 ? (
            <EmptyState
              icon={Clapperboard}
              title="No renders yet"
              description="Open a composition and choose “Render MP4”."
            />
          ) : (
            <>
              {canDelete && (
                <p className="mb-3 rounded-xl border border-border bg-white/45 px-3.5 py-2 text-[11px] leading-relaxed text-muted">
                  Deleting a finished render removes its MP4, poster and subtitles from storage.
                  Need to clean up older videos and studio clips in bulk? Open{" "}
                  <Link
                    href="/renders?tab=storage"
                    className="font-bold text-orange-700 underline underline-offset-2"
                  >
                    Storage cleanup
                  </Link>
                  .
                </p>
              )}
              <RenderList
                jobs={jobs}
                canManage={canManage}
                canDelete={canDelete}
                showComposition
                createdLabels={createdLabels}
              />
            </>
          )
        ) : cleanupError ? (
          <div className="rounded-2xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-800">
            {cleanupError}
          </div>
        ) : (
          <MediaCleanup items={cleanupItems} canDelete={canDelete} />
        )}
      </div>
    </>
  );
}
