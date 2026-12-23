"use client";

import { GitCompare, History, RotateCcw, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/format";
import type { CheckpointSummary } from "@/lib/video/service";
import { checkpointSpecAction, listCheckpointsAction } from "../../code-actions";
import type { SavedVersion } from "./draft-state";

export const SOURCE_LABELS: Record<string, string> = {
  created: "Created",
  edit: "Edited",
  creative: "Creative Mode",
  code: "Code Mode",
  ai_assistant: "AI assistant",
  script: "Script",
  narration: "Narration",
  director: "AI Director",
  restore: "Restored",
  visual_assets: "Visual Asset Studio",
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

/**
 * Revision history: every replaced revision is a checkpoint. Compare any of
 * them with the current version, restore one (a new revision, itself
 * undoable), or undo the last save.
 */
export function HistoryPanel({
  compositionId,
  saved,
  canEdit,
  onCompare,
  onRestore,
}: {
  compositionId: string;
  saved: SavedVersion;
  canEdit: boolean;
  onCompare: (checkpoint: CheckpointSummary, text: string) => void;
  onRestore: (checkpoint: CheckpointSummary) => void;
}) {
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void listCheckpointsAction(compositionId).then((result) => {
      if (!alive) return;
      if (result.ok) {
        setCheckpoints(result.checkpoints);
        setError(null);
      } else setError(result.error);
    });
    return () => {
      alive = false;
    };
  }, [compositionId, saved.revision]);

  const compare = async (cp: CheckpointSummary) => {
    setBusy(cp.id);
    const result = await checkpointSpecAction(cp.id);
    setBusy(null);
    if (result.ok) onCompare(cp, result.text);
    else setError(result.error);
  };

  const previous = checkpoints?.find((c) => c.revision === saved.revision - 1);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-xs text-subtle">
          Every save keeps the previous revision. Restoring creates a new revision, so it can be
          undone too.
        </p>
        {canEdit && previous && (
          <Button size="sm" variant="secondary" onClick={() => onRestore(previous)}>
            <Undo2 className="h-4 w-4" aria-hidden="true" /> Undo last save
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="mb-2 text-sm text-danger">
          {error}
        </p>
      )}
      <ol className="flex flex-col gap-2" aria-label="Revision history">
        <li className="rounded-md border border-orange-500/40 bg-orange-500/5 px-3 py-2">
          <div className="flex items-center gap-2 text-sm">
            <History className="h-4 w-4 text-orange-600" aria-hidden="true" />
            <span className="font-medium">r{saved.revision}</span>
            <Badge tone="orange">current</Badge>
            <span className="text-muted">{sourceLabel(saved.lastChangeSource)}</span>
          </div>
          {saved.lastChangeSummary && (
            <p className="mt-0.5 truncate pl-6 text-xs text-subtle">{saved.lastChangeSummary}</p>
          )}
        </li>
        {checkpoints === null && !error && (
          <li className="text-sm text-subtle">Loading history…</li>
        )}
        {checkpoints?.length === 0 && (
          <li className="text-sm text-subtle">
            No earlier revisions yet. They appear after the first save.
          </li>
        )}
        {checkpoints?.map((cp) => (
          <li key={cp.id} className="rounded-md border border-border px-3 py-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">r{cp.revision}</span>
              <span className="text-muted">{sourceLabel(cp.source)}</span>
              <span className="text-xs text-subtle">{formatRelativeTime(cp.authoredAt)}</span>
              <span className="ml-auto flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void compare(cp)}
                  disabled={busy === cp.id}
                  aria-label={`Compare revision ${cp.revision} with current`}
                >
                  <GitCompare className="h-4 w-4" aria-hidden="true" /> Compare
                </Button>
                {canEdit && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onRestore(cp)}
                    aria-label={`Restore revision ${cp.revision}`}
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" /> Restore
                  </Button>
                )}
              </span>
            </div>
            {cp.summary && <p className="mt-0.5 truncate text-xs text-subtle">{cp.summary}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}
