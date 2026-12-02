import { hasRoleAtLeast } from "@imagineer/shared";
import { ChevronLeft, Clapperboard, Images } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/shell/empty-state";
import { buttonClassName } from "@/components/ui/button";
import { PageHeader } from "@/components/shell/page-header";
import { formatRelativeTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { getProject, listCompositions } from "@/lib/video/service";
import { CompositionThumbnail } from "../_components/composition-thumbnail";
import { NewCompositionButton } from "../_components/new-composition-form";

export const metadata: Metadata = { title: "Project" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!UUID.test(projectId)) notFound();
  const viewer = await getViewerContext();
  if (!viewer.activeWorkspace) notFound();

  const db = await createClient();
  const project = await getProject(db, projectId);
  if (!project) notFound();
  const compositions = await listCompositions(db, projectId);
  const canEdit = hasRoleAtLeast(viewer.activeWorkspace.role, "member");

  return (
    <>
      <Link
        href="/projects"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Projects
      </Link>
      <PageHeader
        title={project.name}
        description={project.description ?? "Compositions in this project."}
        actions={
          <>
            <Link
              href={`/projects/${project.id}/studio`}
              className={buttonClassName({ variant: "secondary" })}
            >
              <Images className="h-4 w-4" aria-hidden="true" />
              Visual Asset Studio
            </Link>
            {canEdit && <NewCompositionButton projectId={project.id} />}
          </>
        }
      />

      {compositions.length === 0 ? (
        <EmptyState
          icon={Clapperboard}
          title="No compositions yet"
          description="Start from the “Made in code” demo to see every feature of the engine."
          action={
            canEdit ? (
              <NewCompositionButton projectId={project.id} label="Create from template" />
            ) : undefined
          }
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {compositions.map((c) => (
            <li key={c.id}>
              <Link
                href={`/projects/${project.id}/compositions/${c.id}`}
                className="group block overflow-hidden rounded-lg border border-border bg-surface shadow-card transition-colors hover:border-orange-500/40"
              >
                <CompositionThumbnail spec={c.spec} id={c.id} />
                <div className="border-t border-border p-4">
                  <h2 className="truncate font-semibold group-hover:text-orange-200">{c.name}</h2>
                  <p className="mt-1 text-xs text-muted tabular-nums">
                    {c.width}×{c.height} · {c.fps} fps · {(c.durationInFrames / c.fps).toFixed(1)}s
                  </p>
                  <p className="mt-0.5 text-xs text-subtle">
                    Edited {formatRelativeTime(c.updatedAt).toLowerCase()}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
