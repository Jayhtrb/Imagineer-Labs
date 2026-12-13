import { hasRoleAtLeast } from "@imagineer/shared";
import { ChevronLeft, Loader2, ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadReferenceVideo } from "@/lib/analyzer/service";
import { visionAnalysisSchema } from "@/lib/analyzer/vision";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { AnalyzeButton, DeleteButton } from "../_components/detail-actions";
import { FramesPanel } from "../_components/frames-panel";
import { GuidancePanel } from "../_components/guidance-panel";
import { InsightsPanel } from "../_components/insights-panel";
import { ProbePanel } from "../_components/probe-panel";
import { StatusBadge } from "../_components/status-badge";
import { formatDuration } from "../_components/video-card";

export const metadata: Metadata = { title: "Video Analyzer" };
// The vision analysis calls an image-capable model.
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ReferenceVideoPage({
  params,
}: {
  params: Promise<{ videoId: string }>;
}) {
  const { videoId } = await params;
  if (!UUID.test(videoId)) notFound();
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) notFound();
  const db = await createClient();
  const video = await loadReferenceVideo(db, videoId);
  if (!video) notFound();

  const rawFrames = Array.isArray(video.keyframes)
    ? (video.keyframes as { path: string; at: number }[])
    : [];
  const signed = rawFrames.length
    ? ((
        await db.storage.from("references").createSignedUrls(
          rawFrames.map((f) => f.path),
          3600,
        )
      ).data ?? [])
    : [];
  const frames = rawFrames.map((frame) => ({
    at: frame.at,
    url: signed.find((s) => s.path === frame.path)?.signedUrl ?? null,
  }));
  const vision = visionAnalysisSchema.safeParse(video.vision).data ?? null;

  const canEdit = hasRoleAtLeast(workspace.role, "member");
  const isAdmin = hasRoleAtLeast(workspace.role, "admin");
  const waiting = video.status === "uploaded" || video.status === "probing";
  const canAnalyze = canEdit && (video.status === "probed" || video.status === "analyzed");

  return (
    <>
      <Link
        href="/analyzer"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Video Analyzer
      </Link>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">
            {video.name}
          </h1>
          {video.description && (
            <p className="mt-1 max-w-2xl text-sm text-muted">{video.description}</p>
          )}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <StatusBadge status={video.status} />
            <Badge tone="neutral">{formatDuration(video.durationSeconds)}</Badge>
            {video.probe && (
              <Badge tone="neutral">
                {video.probe.width}×{video.probe.height}
              </Badge>
            )}
            {video.projectName && <Badge tone="purple">{video.projectName}</Badge>}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <AnalyzeButton videoId={video.id} enabled={canAnalyze} />
          {isAdmin && <DeleteButton videoId={video.id} />}
        </div>
      </div>

      {waiting && (
        <Card>
          <CardContent className="flex items-center gap-3 py-8">
            <Loader2 className="h-5 w-5 shrink-0 animate-spin text-purple-300" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium text-foreground">
                Waiting for the worker to probe this video…
              </p>
              <p className="mt-0.5 text-sm text-muted">
                The render worker measures duration, resolution, frame rate, audio and scene cuts.
                Refresh in a moment.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {video.status === "failed" && (
        <Card>
          <CardHeader>
            <CardTitle>Probe failed</CardTitle>
            <CardDescription>The worker could not read this file.</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted">{video.error ?? "Unknown error."}</p>
          </CardContent>
        </Card>
      )}

      {video.probe && (
        <div className="mt-6 flex flex-col gap-6">
          <ProbePanel probe={video.probe} />
          <FramesPanel
            videoId={video.id}
            frames={frames}
            vision={vision}
            visionModel={video.visionModel}
            canEdit={canEdit}
          />
          {video.insights && <InsightsPanel insights={video.insights} />}
          {video.guidance && <GuidancePanel videoId={video.id} guidance={video.guidance} />}
          {!video.insights && canAnalyze && (
            <Card>
              <CardContent className="flex items-center gap-3 py-6">
                <ScanSearch className="h-5 w-5 shrink-0 text-purple-300" aria-hidden="true" />
                <p className="text-sm text-muted">
                  Ready to analyze. Run the creative analysis to generate insights and production
                  guidance.
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
