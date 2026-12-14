"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { advanceProductionAction } from "../actions";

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
    case "locked":
      return "Another executor is running this production";
    case "missing":
      return "Production not found";
    default:
      return status ?? "Idle";
  }
}

/**
 * Autopilot driver: advances the persisted workflow one bounded batch per
 * server action until it reaches a terminal state (awaiting review, failed or
 * canceled). The workflow state lives in the database, so closing the tab is
 * safe — reopening the page resumes from the last completed stage.
 */
export function ProductionRunner({
  runId,
  initialStatus,
  initialProgress,
  autopilot,
}: {
  runId: string;
  initialStatus: string;
  initialProgress: number;
  autopilot: boolean;
}) {
  const router = useRouter();
  const [running, setRunning] = useState(autopilot && ACTIVE.has(initialStatus));
  const [status, setStatus] = useState(initialStatus);
  const [progress, setProgress] = useState(initialProgress);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const step = async () => {
      if (cancelled) return;
      try {
        const result = await advanceProductionAction(runId);
        if (cancelled) return;
        if (!result.ok) {
          setMessage(result.error ?? "The production runner failed.");
          setRunning(false);
          router.refresh();
          return;
        }
        const nextStatus = result.status ?? "running";
        if (nextStatus === "locked") {
          setMessage("Another executor holds the lock; retrying shortly.");
          timer = setTimeout(step, 2500);
          return;
        }
        setStatus(nextStatus);
        setProgress(result.progress ?? 0);
        setMessage(
          nextStatus === "running"
            ? "Advancing the next stage…"
            : statusLabel(nextStatus, result.progress),
        );
        router.refresh();
        if (!ACTIVE.has(nextStatus)) {
          setRunning(false);
          return;
        }
        timer = setTimeout(step, 1400);
      } catch (error) {
        if (cancelled) return;
        setMessage(error instanceof Error ? error.message : "The production runner failed.");
        setRunning(false);
      }
    };

    timer = setTimeout(step, 350);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [running, runId, router]);

  const active = ACTIVE.has(status);
  if (!active && !running) return null;

  return (
    <div className="flex flex-col gap-3 rounded-[24px] p-5 glass sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-bold text-foreground">
          <span
            className={`inline-block h-2 w-2 rounded-full ${running ? "animate-pulse bg-success" : "bg-subtle"}`}
          />
          {running ? "Autopilot is running" : "Autopilot paused"} · {statusLabel(status, progress)}
        </p>
        <p className="mt-1 text-xs text-muted">
          {message ||
            "The orchestrator runs one bounded batch per step. State is persisted, so you can leave and resume safely."}
        </p>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => setRunning((value) => !value)}
      >
        {running ? "Pause autopilot" : "Resume autopilot"}
      </Button>
    </div>
  );
}
