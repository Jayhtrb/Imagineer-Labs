"use client";

import { History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { VersionSummary } from "@/lib/director/service";
import { OpForm, type SessionRef } from "./op-form";

export function HistoryPanel({
  session,
  versions,
  currentId,
  approvedId,
  canEdit,
  labels,
}: {
  session: SessionRef;
  versions: VersionSummary[];
  currentId: string;
  approvedId: string | null;
  canEdit: boolean;
  labels: Record<string, string>;
}) {
  return (
    <ol className="flex flex-col gap-2" aria-label="Version history">
      {versions.map((v) => (
        <li
          key={v.id}
          className="rounded-md border border-border bg-surface-raised px-3 py-2 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <History className="h-3 w-3 text-subtle" aria-hidden="true" />v{v.number}
            </span>
            <span className="flex gap-1">
              {v.id === currentId && <Badge tone="orange">current</Badge>}
              {v.id === approvedId && <Badge tone="success">approved</Badge>}
            </span>
          </div>
          <p className="mt-1 text-foreground/80">{v.summary}</p>
          <p className="text-subtle">
            {labels[v.id]}
            {v.generatedBy ? ` · ${v.generatedBy}` : ""}
          </p>
          {canEdit && v.id !== currentId && (
            <OpForm
              session={session}
              op="restore"
              fields={{ restoreVersionId: v.id }}
              label="Restore"
              variant="ghost"
              className="mt-1"
            />
          )}
        </li>
      ))}
    </ol>
  );
}
