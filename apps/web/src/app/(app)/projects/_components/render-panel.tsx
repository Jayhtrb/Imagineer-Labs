"use client";

import { Download, FileText, Film, ImageIcon, Loader2, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { deleteMediaItemsAction } from "@/lib/media/actions";
import type { RenderJobSummary, RenderStatus } from "@/lib/video/service";
import { cn } from "@/lib/utils";
import { cancelRenderAction, requestRenderAction, type VideoActionState } from "../actions";

const STATUS: Record<
  RenderStatus,
  { label: string; tone: "neutral" | "orange" | "purple" | "success" | "warning" }
> = {
  queued: { label: "Queued", tone: "neutral" },
  rendering: { label: "Rendering", tone: "orange" },
  succeeded: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "warning" },
  canceled: { label: "Canceled", tone: "neutral" },
};

const isActive = (job: RenderJobSummary) => job.status === "queued" || job.status === "rendering";

/** Refreshes server data while any render is in progress. */
export function RenderStatusPoller({
  active,
  intervalMs = 2500,
}: {
  active: boolean;
  intervalMs?: number;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs, router]);
  return null;
}

export function RenderButton({
  compositionId,
  disabled,
}: {
  compositionId: string;
  disabled?: boolean;
}) {
  const [state, action, pending] = useActionState<VideoActionState, FormData>(
    requestRenderAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="compositionId" value={compositionId} />
      <Button type="submit" disabled={pending || disabled} className="w-full">
        <Film className="h-4 w-4" aria-hidden="true" />
        {pending ? "Queuing…" : "Render MP4"}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

function formatBytes(bytes: number | null) {
  if (bytes == null) return null;
  return bytes > 1_048_576
    ? `${(bytes / 1_048_576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function CancelButton({ jobId }: { jobId: string }) {
  const [state, action, pending] = useActionState<VideoActionState, FormData>(
    cancelRenderAction,
    {},
  );
  return (
    <form action={action}>
      <input type="hidden" name="jobId" value={jobId} />
      <Button type="submit" variant="ghost" size="sm" disabled={pending} aria-label="Cancel render">
        <X className="h-3.5 w-3.5" aria-hidden="true" />
        Cancel
      </Button>
      {state.error && <p className="text-xs text-danger">{state.error}</p>}
    </form>
  );
}

function DeleteRenderButton({ jobId }: { jobId: string }) {
  const router = useRouter();
  const [stage, setStage] = useState<"idle" | "confirm" | "deleting">("idle");
  const [error, setError] = useState<string | null>(null);

  async function runDelete() {
    setStage("deleting");
    setError(null);
    const result = await deleteMediaItemsAction([{ kind: "render", id: jobId }]);
    if (!result.ok) {
      setError(result.error ?? "Could not delete the render.");
      setStage("confirm");
      return;
    }
    setStage("idle");
    router.refresh();
  }

  if (stage === "idle") {
    return (
      <div className="flex flex-col items-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setStage("confirm")}
          aria-label="Delete this render and its stored files"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          Delete
        </Button>
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {error && <p className="text-xs text-danger">{error}</p>}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={stage === "deleting"}
        onClick={() => {
          setStage("idle");
          setError(null);
        }}
      >
        Cancel
      </Button>
      <Button
        type="button"
        variant="danger"
        size="sm"
        disabled={stage === "deleting"}
        onClick={runDelete}
      >
        {stage === "deleting" && (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        )}
        {stage === "deleting" ? "Deleting…" : "Confirm delete"}
      </Button>
    </div>
  );
}

export function RenderList({
  jobs,
  canManage,
  canDelete = false,
  showComposition = false,
  createdLabels,
}: {
  jobs: RenderJobSummary[];
  canManage: boolean;
  /** Admins can also permanently delete finished/failed/canceled renders and their files. */
  canDelete?: boolean;
  showComposition?: boolean;
  /** Pre-formatted on the server. */
  createdLabels: Record<string, string>;
}) {
  if (jobs.length === 0) {
    return <p className="px-1 py-6 text-center text-sm text-subtle">No renders yet.</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      <RenderStatusPoller active={jobs.some(isActive)} />
      {jobs.map((job) => {
        const status = STATUS[job.status];
        const seconds = (job.durationInFrames / job.fps).toFixed(1);
        return (
          <li
            key={job.id}
            className="rounded-lg border border-border bg-surface-raised p-3"
            aria-label={`Render ${status.label}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                {showComposition && (
                  <p className="truncate text-sm font-medium text-foreground">
                    {job.compositionName}
                  </p>
                )}
                <p className="text-xs text-muted tabular-nums">
                  {job.width}×{job.height} · {job.fps} fps · {seconds}s
                </p>
                <p className="text-xs text-subtle">{createdLabels[job.id]}</p>
              </div>
              <Badge tone={status.tone}>
                {job.status === "rendering" && (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                )}
                {status.label}
              </Badge>
            </div>

            {isActive(job) && (
              <div className="mt-3 flex items-center gap-2">
                <div
                  className="h-1.5 flex-1 overflow-hidden rounded-full bg-graphite-200"
                  role="progressbar"
                  aria-label="Render progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(job.progress * 100)}
                >
                  <div
                    className={cn(
                      "h-full rounded-full bg-brand-gradient transition-[width] duration-500",
                      job.status === "queued" && "animate-pulse",
                    )}
                    style={{
                      width: `${Math.max(job.status === "queued" ? 4 : 2, job.progress * 100)}%`,
                    }}
                  />
                </div>
                <span className="w-9 text-right text-xs text-muted tabular-nums">
                  {Math.round(job.progress * 100)}%
                </span>
                {canManage && <CancelButton jobId={job.id} />}
              </div>
            )}

            {job.status === "failed" && job.error && (
              <p className="mt-2 text-xs text-danger">{job.error}</p>
            )}

            {job.status === "succeeded" && job.hasOutput && (
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <a
                  href={`/renders/${job.id}/download?kind=mp4`}
                  className="inline-flex items-center gap-1 font-medium text-orange-600 hover:text-orange-700"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" /> MP4
                </a>
                <a
                  href={`/renders/${job.id}/download?kind=poster`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-muted hover:text-foreground"
                >
                  <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" /> Poster
                </a>
                <a
                  href={`/renders/${job.id}/download?kind=subtitles`}
                  className="inline-flex items-center gap-1 text-muted hover:text-foreground"
                >
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" /> Subtitles
                </a>
                <span className="ml-auto text-subtle tabular-nums">
                  {formatBytes(job.outputBytes)}
                  {job.renderMs != null && ` · rendered in ${(job.renderMs / 1000).toFixed(1)}s`}
                </span>
              </div>
            )}

            {canDelete && !isActive(job) && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                <p className="text-[11px] leading-relaxed text-subtle">
                  {job.hasOutput
                    ? "Removes the MP4, poster and subtitles from storage."
                    : "Removes this render record. No stored files remain."}
                </p>
                <DeleteRenderButton jobId={job.id} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
