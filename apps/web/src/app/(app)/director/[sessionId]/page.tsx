import { buildComposition, resolveFormat, reviewDocument } from "@imagineer/director";
import { hasRoleAtLeast } from "@imagineer/shared";
import { getSceneSpans } from "@imagineer/video-core";
import { CompositionFrame } from "@imagineer/video-react";
import { ArrowUpRight, ChevronLeft, Images } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { buttonClassName } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadSession } from "@/lib/director/service";
import { formatRelativeTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listVoiceConnections } from "@/lib/voice/service";
import { BriefCard } from "../_components/brief-card";
import { CastSection } from "../_components/cast-section";
import { ConceptsSection } from "../_components/concepts-section";
import { HistoryPanel } from "../_components/history-panel";
import { OpForm } from "../_components/op-form";
import { ReviewSection } from "../_components/review-section";
import { SceneCard } from "../_components/scene-card";

export const metadata: Metadata = { title: "AI Director" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Step({
  n,
  title,
  description,
  children,
  id,
}: {
  n: number;
  title: string;
  description: string;
  children: ReactNode;
  id: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle id={id}>
          <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-brand-gradient text-xs font-bold text-graphite-950">
            {n}
          </span>
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export default async function DirectorSessionPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { sessionId } = await params;
  if (!UUID.test(sessionId)) notFound();
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) notFound();
  const db = await createClient();
  const loaded = await loadSession(db, sessionId);
  if (!loaded?.current) notFound();

  const { session, current, versions } = loaded;
  const doc = current.document;
  const ref = { sessionId: session.id, versionId: current.id };
  const canEdit = hasRoleAtLeast(workspace.role, "member") && session.status !== "archived";
  const format = resolveFormat(doc.brief.platform, doc.brief.aspect);
  const voiceConnections = canEdit ? await listVoiceConnections(db, workspace.id) : [];

  // Compile the storyboard for thumbnails and the review preview (pure, no rendering).
  const built = doc.storyboard ? buildComposition(doc, { scale: 0.5 }) : null;
  const composition = built?.validation.success ? built.validation.composition : null;
  const spans = composition ? getSceneSpans(composition) : [];
  const review = reviewDocument(doc);
  const versionLabels = Object.fromEntries(
    versions.map((v) => [v.id, formatRelativeTime(v.createdAt)]),
  );
  const speakers = doc.cast.map((c) => c.speaker);

  // Scene visuals progress (Visual Asset Studio candidates made from this storyboard).
  const { data: visualRows } = doc.storyboard
    ? await db
        .from("visual_assets")
        .select("source_scene_id, status")
        .eq("source_session_id", session.id)
        .limit(2000)
    : { data: [] };
  const visuals = new Map<string, { total: number; review: number; approved: number }>();
  for (const row of visualRows ?? []) {
    if (!row.source_scene_id || row.status === "archived") continue;
    const v = visuals.get(row.source_scene_id) ?? { total: 0, review: 0, approved: 0 };
    v.total++;
    if (row.status === "generated") v.review++;
    if (row.status === "approved" || row.status === "attached") v.approved++;
    visuals.set(row.source_scene_id, v);
  }
  const studioHref = `/projects/${session.projectId}/studio?session=${session.id}`;

  return (
    <>
      <Link
        href="/director"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> AI Director
      </Link>
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">
            {session.title}
          </h1>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Badge tone={session.status === "approved" ? "success" : "neutral"}>
              {session.status}
            </Badge>
            <Badge tone="neutral">v{current.number}</Badge>
            <Badge tone="neutral">
              {format.width}×{format.height}
            </Badge>
            {session.projectName && <Badge tone="purple">{session.projectName}</Badge>}
          </div>
        </div>
        {session.compositionId && (
          <Link
            href={`/projects/${session.projectId}/compositions/${session.compositionId}`}
            className={buttonClassName({ variant: "secondary" })}
          >
            Open approved composition <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Brief</CardTitle>
            </CardHeader>
            <CardContent>
              <BriefCard
                session={ref}
                brief={doc.brief}
                format={`${format.aspect} · ${format.width}×${format.height}`}
                canEdit={canEdit}
              />
            </CardContent>
          </Card>

          <Step
            n={1}
            id="step-concepts"
            title="Concepts & hooks"
            description="Pick a concept and the hook that opens the video. Regenerate or edit any single hook."
          >
            <ConceptsSection session={ref} doc={doc} canEdit={canEdit} />
          </Step>

          <Step
            n={2}
            id="step-storyboard"
            title="Storyboard"
            description="Scene-by-scene visual direction, timing, transitions and narration. Edit anything; regenerate one scene or one line at a time."
          >
            {doc.storyboard ? (
              <div className="flex flex-col gap-4">
                <p className="text-sm text-muted">
                  <span className="font-medium text-foreground">{doc.storyboard.title}</span> ·{" "}
                  {doc.storyboard.palette} palette · {doc.storyboard.music.mood} music at{" "}
                  {doc.storyboard.music.bpm} bpm
                </p>
                <ol className="flex flex-col gap-3">
                  {doc.storyboard.scenes.map((scene, i) => {
                    const span = spans.find((s) => s.scene.id === scene.id);
                    const frame = span ? span.start + Math.floor((span.end - span.start) * 0.6) : 0;
                    return (
                      <SceneCard
                        key={scene.id}
                        session={ref}
                        scene={scene}
                        index={i}
                        speakers={speakers}
                        canEdit={canEdit}
                        extendedBy={built?.extended[scene.id]}
                        thumbnail={
                          composition ? (
                            <CompositionFrame
                              composition={composition}
                              frame={frame}
                              idPrefix={`thumb-${scene.id}`}
                              width="100%"
                              height="100%"
                              className="block aspect-video h-full w-full object-contain"
                              preserveAspectRatio="xMidYMid meet"
                              aria-hidden="true"
                            />
                          ) : null
                        }
                      />
                    );
                  })}
                </ol>
                {canEdit && (
                  <OpForm
                    session={ref}
                    op="generate_storyboard"
                    label="Regenerate whole storyboard"
                    pendingLabel="Directing…"
                    variant="ghost"
                  />
                )}
                <div className="border-t border-border pt-4">
                  <h3 className="mb-2 text-sm font-semibold">Cast & voices</h3>
                  <CastSection
                    session={ref}
                    cast={doc.cast}
                    connections={voiceConnections}
                    canEdit={canEdit}
                  />
                </div>
              </div>
            ) : canEdit && doc.selectedConceptId ? (
              <OpForm
                session={ref}
                op="generate_storyboard"
                label="Generate storyboard"
                pendingLabel="Directing…"
                variant="primary"
                size="md"
              />
            ) : (
              <p className="text-sm text-subtle">Choose a concept and hook first.</p>
            )}
          </Step>

          <Step
            n={3}
            id="step-visuals"
            title="Scene visuals"
            description="Turn each scene's visual direction into an image prompt, generate candidates, compare and approve them in the Visual Asset Studio. Nothing is inserted until you choose to."
          >
            {doc.storyboard ? (
              <div className="flex flex-col gap-3">
                <ul className="grid gap-2 sm:grid-cols-2">
                  {doc.storyboard.scenes.map((scene, i) => {
                    const v = visuals.get(scene.id);
                    return (
                      <li key={scene.id}>
                        <Link
                          href={`${studioHref}#scene-${scene.id}`}
                          className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-3 py-2 text-sm hover:border-border-strong"
                        >
                          <span className="min-w-0 truncate">
                            <span className="text-subtle">{i + 1}.</span> {scene.title}
                          </span>
                          <span className="flex shrink-0 gap-1">
                            {v?.approved ? (
                              <Badge tone="success">{v.approved} approved</Badge>
                            ) : null}
                            {v?.review ? <Badge tone="purple">{v.review} to review</Badge> : null}
                            {!v && <Badge tone="neutral">No images</Badge>}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
                <Link href={studioHref} className={buttonClassName({ variant: "secondary" })}>
                  <Images className="h-4 w-4" aria-hidden="true" />
                  Open Visual Asset Studio
                </Link>
              </div>
            ) : (
              <p className="text-sm text-subtle">Generate a storyboard first.</p>
            )}
          </Step>

          <Step
            n={4}
            id="step-review"
            title="Review & approve"
            description="Check the preview and the checklist. Approval builds an editable composition — it never renders automatically."
          >
            {doc.storyboard ? (
              <ReviewSection
                session={ref}
                composition={composition}
                review={review}
                canEdit={canEdit}
                approved={session.approvedVersionId === current.id}
              />
            ) : (
              <p className="text-sm text-subtle">Generate a storyboard to review it.</p>
            )}
          </Step>
        </div>

        <aside className="min-w-0">
          <Card className="lg:sticky lg:top-20">
            <CardHeader>
              <CardTitle>History</CardTitle>
              <CardDescription>
                Every change is a version. Restoring creates a new one.
              </CardDescription>
            </CardHeader>
            <CardContent className="max-h-[70vh] overflow-y-auto">
              <HistoryPanel
                session={ref}
                versions={versions}
                currentId={current.id}
                approvedId={session.approvedVersionId}
                canEdit={canEdit}
                labels={versionLabels}
              />
            </CardContent>
          </Card>
        </aside>
      </div>
    </>
  );
}
