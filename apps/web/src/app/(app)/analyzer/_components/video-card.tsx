import { ChevronRight, Film } from "lucide-react";
import Link from "next/link";
import { formatRelativeTime } from "@/lib/format";
import type { ReferenceVideoSummary } from "@/lib/analyzer/service";
import { StatusBadge } from "./status-badge";

export function formatDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const minutes = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function VideoCard({ video }: { video: ReferenceVideoSummary }) {
  return (
    <Link
      href={`/analyzer/${video.id}`}
      className="group flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised"
    >
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-purple-500/10 text-purple-300">
          <Film className="h-5 w-5" aria-hidden="true" />
        </span>
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <span className="truncate font-medium text-foreground">{video.name}</span>
            <StatusBadge status={video.status} />
          </span>
          <span className="block truncate text-xs text-subtle">
            {formatDuration(video.durationSeconds)} · {video.projectName ?? "No project"} · added{" "}
            {formatRelativeTime(video.createdAt).toLowerCase()}
          </span>
        </span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-subtle" aria-hidden="true" />
    </Link>
  );
}
