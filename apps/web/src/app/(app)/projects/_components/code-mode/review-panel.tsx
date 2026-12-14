"use client";

import type { RiskWarning, StructuralChange } from "@imagineer/code-mode";
import { AlertTriangle, Check, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

const CodeDiff = dynamic(() => import("./monaco").then((m) => m.CodeDiff), { ssr: false });

export interface ReviewItem {
  kind: "ai" | "script" | "changes" | "checkpoint" | "incoming";
  title: string;
  summary?: string;
  /** Left/right of the diff. */
  beforeLabel: string;
  afterLabel: string;
  beforeText: string;
  afterText: string;
  changes?: StructuralChange[];
  warnings?: RiskWarning[];
  meta?: ReactNode;
  /** Primary action (e.g. "Apply to draft", "Restore r5"); absent = view only. */
  action?: { label: string; run: () => void | Promise<void>; pending?: boolean };
}

function short(value: unknown): string {
  if (value === undefined) return "—";
  const text = typeof value === "string" ? `"${value}"` : JSON.stringify(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/** Side-by-side diff + structured change list. Nothing changes until the user acts. */
export function ReviewPanel({ item, onClose }: { item: ReviewItem; onClose: () => void }) {
  const [confirmed, setConfirmed] = useState(false);
  const risky = (item.warnings?.length ?? 0) > 0;
  const noChanges = item.beforeText === item.afterText;

  return (
    <section aria-label={item.title} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{item.title}</h3>
          {item.summary && <p className="mt-0.5 text-sm text-muted">{item.summary}</p>}
          {item.meta && <div className="mt-1 text-xs text-subtle">{item.meta}</div>}
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close review">
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      {risky && (
        <div
          role="alert"
          className="border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning"
        >
          <p className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> Please check before
            applying:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {item.warnings!.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}

      {item.changes && item.changes.length > 0 && (
        <details
          className="border-b border-border px-4 py-2 text-xs"
          open={item.changes.length <= 6}
        >
          <summary className="cursor-pointer text-muted">
            {item.changes.length} change{item.changes.length === 1 ? "" : "s"}
          </summary>
          <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto font-mono" aria-label="Changes">
            {item.changes.slice(0, 50).map((c, i) => (
              <li key={i} className="truncate">
                <span
                  className={
                    c.kind === "added"
                      ? "text-success"
                      : c.kind === "removed"
                        ? "text-danger"
                        : "text-orange-600"
                  }
                >
                  {c.kind}
                </span>{" "}
                <span className="text-foreground/80">{c.path}</span>
                {c.kind === "changed" && (
                  <span className="text-subtle">
                    {" "}
                    {short(c.before)} → {short(c.after)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="flex items-center justify-between px-4 pt-2 text-[11px] tracking-wide text-subtle uppercase">
        <span>{item.beforeLabel}</span>
        <span>{item.afterLabel}</span>
      </div>
      <div className="min-h-[16rem] flex-1 px-2 pb-2" data-testid="review-diff">
        {noChanges ? (
          <p className="p-4 text-sm text-muted">No differences.</p>
        ) : (
          <CodeDiff original={item.beforeText} modified={item.afterText} ariaLabel="Diff" />
        )}
      </div>

      {item.action && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3">
          {risky && (
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="h-4 w-4 accent-orange-500"
              />
              I&apos;ve checked the warnings above
            </label>
          )}
          <Button
            size="sm"
            onClick={() => void item.action!.run()}
            disabled={item.action.pending || (risky && !confirmed) || noChanges}
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            {item.action.label}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Discard
          </Button>
        </div>
      )}
    </section>
  );
}
