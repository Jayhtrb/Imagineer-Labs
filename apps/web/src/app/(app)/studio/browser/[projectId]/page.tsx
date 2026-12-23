import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  buildHtmlForStudioVersion,
  getStudioProject,
  getStudioSignedUrl,
  listLatestAgentRuns,
} from "@/lib/browser-studio/service";
import { BrowserStudioEditor } from "../_components/browser-studio-editor";

export const metadata: Metadata = { title: "Browser Studio — Editor" };

export default async function BrowserStudioProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ version?: string }>;
}) {
  const { projectId } = await params;
  const { version: versionParam } = await searchParams;
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) notFound();
  const db = await createClient();
  const bundle = await getStudioProject(db, workspace.id, projectId);
  if (!bundle) notFound();
  const selected =
    (versionParam
      ? bundle.versions.find((candidate) => candidate.id === versionParam)
      : undefined) ??
    bundle.currentVersion ??
    bundle.versions[0];
  if (!selected) {
    return (
      <>
        <PageHeader
          title={bundle.project.name}
          description="This project has no saved version yet."
        />
        <Link href="/studio/browser">
          <Button variant="secondary" size="sm">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to Browser Studio
          </Button>
        </Link>
      </>
    );
  }
  let previewHtml = "";
  let previewError: string | null = null;
  try {
    previewHtml = buildHtmlForStudioVersion(bundle.project, selected, { preview: true }).html;
  } catch (error) {
    previewError = error instanceof Error ? error.message : String(error);
  }
  const [previewImageUrl, clipUrl, agentRuns] = await Promise.all([
    getStudioSignedUrl(db, "browser-renders", selected.preview_storage_path, 3600),
    getStudioSignedUrl(db, "browser-renders", selected.clip_storage_path, 3600),
    listLatestAgentRuns(db, workspace.id, projectId, 8),
  ]);
  return (
    <>
      <div className="mb-4">
        <Link
          href="/studio/browser"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All Browser Studio projects
        </Link>
      </div>
      <BrowserStudioEditor
        key={selected.id}
        project={{
          id: bundle.project.id,
          name: bundle.project.name,
          description: bundle.project.description,
          kind: bundle.project.kind,
          controlMode: bundle.project.control_mode,
          status: bundle.project.status,
          brief: bundle.project.brief,
        }}
        versions={bundle.versions.map((v) => ({
          id: v.id,
          versionNumber: v.version_number,
          label: v.label,
          source: v.source,
          createdAt: v.created_at,
          previewStatus: v.preview_status,
          clipStatus: v.clip_status,
          parentVersionId: v.parent_version_id,
        }))}
        selected={{
          id: selected.id,
          versionNumber: selected.version_number,
          title: selected.title,
          subtitle: selected.subtitle,
          files: selected.files,
          packages: selected.packages,
          durationSeconds: selected.duration_seconds,
          width: selected.width,
          height: selected.height,
          fps: selected.fps,
          diagnostics: selected.diagnostics,
          previewStatus: selected.preview_status,
          clipStatus: selected.clip_status,
          clipMediaProbe: selected.clip_media_probe,
          source: selected.source,
        }}
        previewHtml={previewHtml}
        previewError={previewError}
        previewImageUrl={previewImageUrl}
        clipUrl={clipUrl}
        agentRuns={agentRuns.map((run) => ({
          id: run.id,
          mode: run.mode,
          status: run.status,
          attempts: run.attempts,
          report: run.report,
          error: run.error,
          versionId: run.version_id,
          createdAt: run.created_at,
        }))}
      />
    </>
  );
}
