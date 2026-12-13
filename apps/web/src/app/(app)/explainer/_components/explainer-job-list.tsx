"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle, Clock, Loader2, XCircle } from "lucide-react";
import type { BrowserRenderJobSummary, BrowserRenderStatus } from "@/lib/browser-render/service";
import { formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const STATUS_UI: Record<
  BrowserRenderStatus,
  { icon: React.ElementType; label: string; className: string }
> = {
  queued: { icon: Clock, label: "Queued", className: "text-muted" },
  rendering: { icon: Loader2, label: "Rendering…", className: "text-orange-400 animate-spin" },
  done: { icon: CheckCircle, label: "Done", className: "text-emerald-400" },
  failed: { icon: XCircle, label: "Failed", className: "text-red-400" },
};

interface Props {
  jobs: BrowserRenderJobSummary[];
  pollActive: boolean;
}

export function ExplainerJobList({ jobs, pollActive }: Props) {
  const router = useRouter();

  useEffect(() => {
    if (!pollActive) return;
    const id = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(id);
  }, [pollActive, router]);

  if (jobs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-surface px-4 py-10 text-center text-sm text-muted">
        No renders yet. Submit a template to get started.
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-2">
      {jobs.map((job) => {
        const ui = STATUS_UI[job.status];
        const Icon = ui.icon;
        return (
          <li
            key={job.id}
            className="rounded-xl border border-border bg-surface-raised px-4 py-3 flex items-start gap-3"
          >
            <Icon className={cn("mt-0.5 h-4 w-4 flex-shrink-0", ui.className)} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground truncate">
                  {job.width}×{job.height} · {job.fps}fps · {Math.round(job.durationInFrames / job.fps)}s
                </span>
                <span
                  className={cn("text-xs font-semibold flex-shrink-0", ui.className)}
                >
                  {ui.label}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-muted">
                {formatRelativeTime(job.createdAt)}
              </p>
              {job.status === "failed" && job.error && (
                <p className="mt-1 text-xs text-red-400 truncate" title={job.error}>
                  {job.error}
                </p>
              )}
              {job.status === "done" && job.storagePath && (
                <p className="mt-1 text-xs text-emerald-400 truncate font-mono">
                  {job.storagePath}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
