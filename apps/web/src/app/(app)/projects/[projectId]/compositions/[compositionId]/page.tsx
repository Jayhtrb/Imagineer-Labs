import { hasRoleAtLeast } from "@imagineer/shared";
import { ChevronLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatRelativeTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { getComposition, getProject, listRenderJobs } from "@/lib/video/service";
import { listSegments, listVoiceConnections, resolveVoiceAssetUrls } from "@/lib/voice/service";
import { sceneLibraryImage } from "@/lib/visual-assets/placement";
import { listLibrary, resolveLibraryImageUrls } from "@/lib/visual-assets/studio";
import { CompositionWorkspace } from "../../../_components/composition-workspace";
import { DeleteCompositionButton } from "../../../_components/delete-composition";
import { NarrationPanel } from "../../../_components/narration-panel";
import { RenderButton, RenderList } from "../../../_components/render-panel";
import { SceneImages } from "../../../_components/scene-images";

export const metadata: Metadata = { title: "Composition" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CompositionPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; compositionId: string }>;
  searchParams: Promise<{ from?: string; narrated?: string; skipped?: string; failed?: string }>;
}) {
  const { projectId, compositionId } = await params;
  const query = await searchParams;
  const fromDirector = query.from === "director";
  const count = (v?: string) => Math.max(0, Number.parseInt(v ?? "0", 10) || 0);
  if (!UUID.test(projectId) || !UUID.test(compositionId)) notFound();
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) notFound();

  const db = await createClient();
  const [project, record] = await Promise.all([
    getProject(db, projectId),
    getComposition(db, compositionId),
  ]);
  if (!project || !record || record.projectId !== project.id) notFound();
  const [jobs, segments, voiceConnections, voiceUrls, imageUrls, library] = await Promise.all([
    listRenderJobs(db, { workspaceId: workspace.id, compositionId }, 10),
    listSegments(db, compositionId, record.composition),
    listVoiceConnections(db, workspace.id),
    resolveVoiceAssetUrls(db, workspace.id, record.composition),
    resolveLibraryImageUrls(db, workspace.id, record.composition),
    listLibrary(db, workspace.id),
  ]);
  // Preview-only signed URLs, keyed by composition asset id (never saved in the spec).
  const assetUrls = { ...voiceUrls, ...imageUrls };
  const projectLibrary = library.filter(
    (item) =>
      item.projectId === project.id || (item.projectId === null && item.origin === "upload"),
  );

  const canEdit = hasRoleAtLeast(workspace.role, "member");
  const c = record.composition;
  const createdLabels = Object.fromEntries(
    jobs.map((j) => [j.id, `Requested ${formatRelativeTime(j.createdAt).toLowerCase()}`]),
  );

  return (
    // Leaves room for the docked Code Mode drawer (it sets --code-drawer).
    <div className="@container transition-[margin] duration-200 lg:mr-(--code-drawer)">
      <Link
        href={`/projects/${project.id}`}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> {project.name}
      </Link>
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">
            {record.name}
          </h1>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Badge tone="neutral">
              {record.width}×{record.height}
            </Badge>
            <Badge tone="neutral">{record.fps} fps</Badge>
            <Badge tone="neutral">
              {(record.durationInFrames / record.fps).toFixed(1)}s · {record.durationInFrames}{" "}
              frames
            </Badge>
            {c && <Badge tone="purple">{c.scenes.length} scenes</Badge>}
            {c && c.audio.length > 0 && <Badge tone="orange">Audio</Badge>}
            {c && c.subtitles.length > 0 && <Badge tone="orange">Subtitles</Badge>}
            {!c && <Badge tone="warning">Has errors</Badge>}
          </div>
        </div>
        {canEdit && (
          <DeleteCompositionButton
            compositionId={record.id}
            projectId={project.id}
            name={record.name}
          />
        )}
      </div>

      {fromDirector && (
        <div
          role="status"
          className="mb-6 rounded-lg border border-success/30 bg-success/10 px-4 py-3 text-sm text-success"
        >
          Built by the AI Director. {count(query.narrated)} narration line
          {count(query.narrated) === 1 ? "" : "s"} generated
          {count(query.skipped) ? `, ${count(query.skipped)} waiting for a voice` : ""}
          {count(query.failed) ? `, ${count(query.failed)} failed` : ""}. Review it here, then
          choose “Render MP4” when you&apos;re ready — nothing has been rendered yet.
        </div>
      )}
      <div className="grid gap-6 @5xl:grid-cols-3">
        <div className="min-w-0 @5xl:col-span-2">
          <CompositionWorkspace
            compositionId={record.id}
            revision={record.revision}
            lastChangeSource={record.lastChangeSource}
            lastChangeSummary={record.lastChangeSummary}
            composition={c}
            specText={JSON.stringify(c ?? record.rawSpec, null, 2)}
            canEdit={canEdit}
            assetUrls={assetUrls}
          />
        </div>
        <div className="min-w-0">
          <Card>
            <CardHeader>
              <CardTitle>Render</CardTitle>
              <CardDescription>
                Export an H.264 MP4 with AAC audio and a subtitle track. Renders use the last saved
                version.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {canEdit && <RenderButton compositionId={record.id} disabled={!c} />}
              <RenderList jobs={jobs} canManage={canEdit} createdLabels={createdLabels} />
            </CardContent>
          </Card>
          {c && (
            <Card className="mt-6">
              <CardHeader>
                <CardTitle>Scene images</CardTitle>
                <CardDescription>
                  Approved images from the asset library, one per scene. Each change is a new
                  revision you can undo.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <SceneImages
                  projectId={project.id}
                  compositionId={record.id}
                  revision={record.revision}
                  canEdit={canEdit}
                  library={projectLibrary}
                  scenes={c.scenes.map((s) => {
                    const image = sceneLibraryImage(c, s.id);
                    return {
                      id: s.id,
                      name: s.name ?? s.id,
                      current: image
                        ? {
                            libraryAssetId: image.asset.libraryAssetId,
                            url: imageUrls[image.key] ?? null,
                            label: image.asset.label ?? null,
                          }
                        : null,
                    };
                  })}
                />
              </CardContent>
            </Card>
          )}
          <Card className="mt-6">
            <CardHeader>
              <CardTitle>Narration</CardTitle>
              <CardDescription>
                Voiceover and dialogue per scene. Takes are kept, so you can regenerate a single
                line and switch back.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <NarrationPanel
                projectId={project.id}
                compositionId={record.id}
                scenes={(c?.scenes ?? []).map((s) => ({ id: s.id, name: s.name ?? s.id }))}
                segments={segments}
                connections={voiceConnections}
                canEdit={canEdit}
              />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
