import { hasRoleAtLeast } from "@imagineer/shared";
import { ArrowUpRight, ChevronLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shell/page-header";
import { buttonClassName } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { getComposition, getProject, listCompositions } from "@/lib/video/service";
import { sceneLibraryImage } from "@/lib/visual-assets/placement";
import { listImageModels } from "@/lib/visual-assets/service";
import {
  listLibrary,
  loadProjectCandidates,
  projectStoryboards,
  sceneProposals,
} from "@/lib/visual-assets/studio";
import {
  StudioWorkspace,
  type StudioComposition,
} from "../../../assets/_components/studio-workspace";
import type { ModelChoice } from "../../../assets/_components/studio-ui";

export const metadata: Metadata = { title: "Visual Asset Studio" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Project Visual Asset Studio: storyboard scene → visual prompt (editable) →
 * candidates → compare → approve → insert into the scene of a composition.
 */
export default async function StudioPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ session?: string; composition?: string }>;
}) {
  const { projectId } = await params;
  const query = await searchParams;
  if (!UUID.test(projectId)) notFound();
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) notFound();
  const db = await createClient();
  const project = await getProject(db, projectId);
  if (!project) notFound();
  const canEdit = hasRoleAtLeast(workspace.role, "member");

  // The storyboard: the one asked for, else the newest that has scenes.
  const sessions = await projectStoryboards(db, projectId);
  const ordered = [
    ...sessions.filter((s) => s.id === query.session),
    ...sessions.filter((s) => s.id !== query.session),
  ];
  let storyboard: Awaited<ReturnType<typeof sceneProposals>> = null;
  let storyboardSession: (typeof sessions)[number] | undefined;
  for (const s of ordered) {
    storyboard = await sceneProposals(db, s.id);
    if (storyboard) {
      storyboardSession = s;
      break;
    }
  }

  // Target composition: asked for, else the storyboard's, else the newest in the project.
  const compositions = await listCompositions(db, projectId);
  const compositionId =
    (query.composition && compositions.some((c) => c.id === query.composition)
      ? query.composition
      : null) ??
    (storyboardSession?.compositionId &&
    compositions.some((c) => c.id === storyboardSession.compositionId)
      ? storyboardSession.compositionId
      : null) ??
    compositions[0]?.id ??
    null;
  const record = compositionId ? await getComposition(db, compositionId) : null;
  let composition: StudioComposition | null = null;
  if (record?.composition) {
    const c = record.composition;
    composition = {
      id: record.id,
      name: record.name,
      revision: record.revision,
      scenes: c.scenes.map((s) => ({ id: s.id, name: s.name ?? s.id })),
      sceneImages: Object.fromEntries(
        c.scenes.flatMap((s) => {
          const image = sceneLibraryImage(c, s.id);
          return image ? [[s.id, image.asset.libraryAssetId]] : [];
        }),
      ),
    };
  }

  const [candidates, library, modelOptions] = await Promise.all([
    loadProjectCandidates(db, projectId),
    listLibrary(db, workspace.id, { projectId }),
    canEdit ? listImageModels(db, workspace.id) : Promise.resolve([]),
  ]);
  const models: ModelChoice[] = modelOptions.map((m) => ({
    value: `${m.provider}|${m.id}|${m.connectionId ?? ""}`,
    label: m.connectionLabel ? `${m.label} · ${m.connectionLabel}` : m.label,
    live: m.live,
    maxCandidates: m.capabilities.maxCandidates,
  }));

  return (
    <>
      <Link
        href={`/projects/${project.id}`}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> {project.name}
      </Link>
      <PageHeader
        title="Visual Asset Studio"
        description={
          storyboard
            ? `Scene visuals for “${storyboard.title}”. Edit each AI-proposed prompt, generate candidates, compare and approve — then insert the approved image into its scene.`
            : "Generate, review and approve images for this project, then insert them into scenes."
        }
        actions={
          composition ? (
            <Link
              href={`/projects/${project.id}/compositions/${composition.id}`}
              className={buttonClassName({ variant: "secondary" })}
            >
              Open {composition.name} <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          ) : undefined
        }
      />
      {(sessions.length > 1 || compositions.length > 1) && (
        <form className="mb-6 flex flex-wrap items-end gap-3 text-sm" method="get">
          {sessions.length > 1 && (
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted">Storyboard</span>
              <select
                name="session"
                defaultValue={storyboard?.sessionId}
                className="h-9 rounded-md border border-border-strong bg-graphite-950 px-2"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {compositions.length > 1 && (
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted">Insert into</span>
              <select
                name="composition"
                defaultValue={composition?.id}
                className="h-9 rounded-md border border-border-strong bg-graphite-950 px-2"
              >
                {compositions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="submit" className={buttonClassName({ variant: "secondary", size: "sm" })}>
            Switch
          </button>
        </form>
      )}
      {!composition && (
        <p className="mb-6 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning">
          {compositions.length
            ? "The selected composition has errors, so images can't be inserted until it's fixed in Code Mode."
            : "This project has no composition yet. Approve the storyboard in the AI Director (or create a composition) to insert images into scenes."}
        </p>
      )}
      <StudioWorkspace
        projectId={project.id}
        storyboard={
          storyboard
            ? {
                sessionId: storyboard.sessionId,
                title: storyboard.title,
                scenes: storyboard.scenes,
              }
            : null
        }
        composition={composition}
        candidates={candidates}
        uploads={library.filter((l) => l.origin === "upload")}
        models={models}
        canEdit={canEdit}
      />
    </>
  );
}
