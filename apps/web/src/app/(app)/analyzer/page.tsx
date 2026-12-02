import { hasRoleAtLeast } from "@imagineer/shared";
import { ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { listReferenceVideos } from "@/lib/analyzer/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listProjects } from "@/lib/video/service";
import { ImportForm } from "./_components/import-form";
import { VideoCard } from "./_components/video-card";

export const metadata: Metadata = { title: "Video Analyzer" };

export default async function AnalyzerPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) {
    return (
      <>
        <PageHeader
          title="Video Analyzer"
          description="Learn from reference videos and turn them into Director briefs."
        />
        <EmptyState
          icon={ScanSearch}
          title="No workspace available"
          description="Sign in with Supabase configured to use the Video Analyzer."
        />
      </>
    );
  }
  const db = await createClient();
  const [videos, projects] = await Promise.all([
    listReferenceVideos(db, workspace.id),
    listProjects(db, workspace.id),
  ]);
  const canEdit = hasRoleAtLeast(workspace.role, "member");

  return (
    <>
      <PageHeader
        title="Video Analyzer"
        description="Import reference videos, probe their structure and run a creative analysis — then seed an AI Director session from what works."
        actions={
          canEdit ? (
            <ImportForm projects={projects.map((p) => ({ id: p.id, name: p.name }))} />
          ) : undefined
        }
      />
      {videos.length === 0 ? (
        <EmptyState
          icon={ScanSearch}
          title="No reference videos yet"
          description="Import a video to learn from its structure, pacing and hooks."
          action={
            canEdit ? (
              <ImportForm projects={projects.map((p) => ({ id: p.id, name: p.name }))} />
            ) : undefined
          }
        />
      ) : (
        <Card>
          <ul className="divide-y divide-border">
            {videos.map((video) => (
              <li key={video.id}>
                <VideoCard video={video} />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
