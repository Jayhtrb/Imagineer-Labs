"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { productionStatusAction, type ProductionStatusState } from "../actions";

const ACTIVE = new Set(["planning", "running"]);

function statusLabel(status: string | undefined, progress: number | undefined): string {
  switch (status) {
    case "planning":
      return "Planning";
    case "running":
      return `Running ${Math.round((progress ?? 0) * 100)}%`;
    case "awaiting_review":
      return "Awaiting review";
    case "failed":
      return "Failed";
    case "canceled":
      return "Canceled";
    default:
      return status ?? "Idle";
  }
}

function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "never";
  if (ms < 5000) return "just now";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s ago`;
  return `${Math.round(ms / 60_000)}m ago`;
}

/**
 * Read-only live view of a background production. The browser never advances
 * the workflow; it only polls status for display. Closing the tab does not
 * stop the persistent worker.
 */
export function ProductionLive({
  runId,
  initialStatus,
  initialProgress,
  initialWorkerOnline,
  initialWorkerCount,
}: {
  runId: string;
  initialStatus: string;
  initialProgress: number;
  initialWorkerOnline: boolean;
  initialWorkerCount: number;
}) {
  const router = useRouter();
  const [running, setRunning] = useState(ACTIVE.has(initialStatus));
  const [status, setStatus] = useState(initialStatus);
  const [progress, setProgress] = useState(initialProgress);
  const [workerOnline, setWorkerOnline] = useState(initialWorkerOnline);
  const [workerCount, setWorkerCount] = useState(initialWorkerCount);
  const [snapshot, setSnapshot] = useState<ProductionStatusState["snapshot"] | null>(null);
  const [workers, setWorkers] = useState<ProductionStatusState["workers"] | null>(null);
  const [message, setMessage] = useState("");
  const lastRefresh = useRef<string>("");

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      if (cancelled) return;
      try {
        const result = await productionStatusAction(runId);
        if (cancelled) return;
        if (!result.ok || !result.snapshot) {
          setMessage(result.error ?? "Could not load the production status.");
          setRunning(false);
          return;
        }
        const next = result.snapshot;
        setSnapshot(next);
        setWorkers(result.workers ?? null);
        setWorkerOnline((result.workers?.onlineCount ?? 0) > 0);
        setWorkerCount(result.workers?.onlineCount ?? 0);
        setStatus(next.status);
        setProgress(next.progress);
        if (lastRefresh.current !== next.updatedAt) {
          lastRefresh.current = next.updatedAt;
          router.refresh();
        }
        if (!ACTIVE.has(next.status)) {
          setRunning(false);
          return;
        }
        timer = setTimeout(poll, 2000);
      } catch (error) {
        if (cancelled) return;
        setMessage(
          error instanceof Error ? error.message : "Could not load the production status.",
        );
        timer = setTimeout(poll, 4000);
      }
    };

    timer = setTimeout(poll, 800);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [running, runId, router]);

  const active = ACTIVE.has(status);
  if (!active && !running && !snapshot) return null;

  const currentStage = snapshot?.currentStage ?? null;
  const failed = snapshot?.failedStages ?? [];
  const recent = snapshot?.recentEvents?.[0];
  const lockedBy = snapshot?.lockedBy ?? null;

  return (
    <div className="flex flex-col gap-2 rounded-[24px] p-5 glass">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-bold text-foreground">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              active ? (workerOnline ? "animate-pulse bg-success" : "bg-warning") : "bg-subtle"
            }`}
          />
          {active
            ? workerOnline
              ? `Background worker executing · ${statusLabel(status, progress)}`
              : `Waiting for the background worker · ${statusLabel(status, progress)}`
            : statusLabel(status, progress)}
        </p>
        <span
          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
            workerOnline
              ? "border-success/25 bg-success/10 text-success"
              : "border-warning/30 bg-warning/10 text-warning"
          }`}
        >
          {workerCount} worker{workerCount === 1 ? "" : "s"} online
        </span>
      </div>
      <p className="text-xs text-muted">
        {!active
          ? `Production ${status}. The browser only displays state; the worker ran the stages.`
          : workerOnline
            ? `This page only polls status — the persistent worker advances the run even if you close this tab.${
                lockedBy ? ` Run lock held by ${lockedBy} (${ago(snapshot?.lockedAt)}).` : ""
              }${currentStage ? ` Current stage: ${currentStage}.` : ""}`
            : "No production worker heartbeat detected. Start it with `pnpm --filter @imagineer/web production:worker` — the run stays queued until a worker claims it."}
      </p>
      {snapshot && (
        <div className="flex flex-wrap gap-1.5 text-[11px] text-muted">
          <span className="rounded-full border border-border bg-white/60 px-2 py-0.5">
            retries: {snapshot.retries}
          </span>
          <span
            className={`rounded-full border px-2 py-0.5 ${
              failed.length > 0
                ? "border-danger/25 bg-danger/10 text-danger"
                : "border-border bg-white/60"
            }`}
          >
            failures: {failed.length}
          </span>
          <span className="rounded-full border border-border bg-white/60 px-2 py-0.5">
            cost:{" "}
            {snapshot.totalCostUsd != null ? `$${snapshot.totalCostUsd.toFixed(4)}` : "unpriced"}
          </span>
          <span className="rounded-full border border-border bg-white/60 px-2 py-0.5">
            deliverables: {snapshot.deliverables.length}
          </span>
          {workers?.latestSeenAt && (
            <span className="rounded-full border border-border bg-white/60 px-2 py-0.5">
              worker seen {ago(workers.latestSeenAt)}
            </span>
          )}
        </div>
      )}
      {failed.length > 0 && (
        <p className="text-xs text-danger">
          {failed.map((stage) => `${stage.key}: ${stage.error ?? "failed"}`).join(" · ")}
        </p>
      )}
      {recent && (
        <p className="text-[11px] text-muted">
          Latest event ({recent.type}): {recent.message}
        </p>
      )}
      {message && <p className="text-xs text-danger">{message}</p>}
    </div>
  );
}
