import type { AdvanceResult } from "./engine";

/**
 * Persistent production worker loop.
 *
 * It polls a run queue, claims at most `concurrency` runs per cycle, gives each
 * one bounded `advance()` call (`maxSteps`) and relies on the orchestrator's
 * per-run lock for cross-process safety. It never re-executes a completed
 * stage and never advances a run that another executor holds. Shutdown is
 * graceful: on abort it finishes in-flight cycles and starts no new work.
 */
export interface ProductionWorkerOptions {
  workerId: string;
  concurrency: number;
  pollIntervalMs: number;
  maxSteps: number;
  signal?: AbortSignal;
  /** Returns candidate active run ids (planning/running); locked runs may still be returned. */
  listRunIds: (limit: number) => Promise<string[]>;
  advance: (
    runId: string,
    workerId: string,
    options: { maxSteps: number },
  ) => Promise<AdvanceResult>;
  /** Called once per observed failed run; may trigger a bounded re-plan. */
  onFailedRun?: (runId: string, result: AdvanceResult) => Promise<void> | void;
  /** Called once after each cycle with the worker's current active run ids. */
  onCycle?: (info: {
    workerId: string;
    activeRuns: string[];
    processed: number;
    failed: number;
    skipped: number;
    errors: number;
  }) => Promise<void> | void;
  onError?: (error: unknown, info: { phase: string; runId?: string }) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface ProductionWorkerCycle {
  started: string[];
  statuses: Record<string, AdvanceResult["status"]>;
  errors: { runId: string; message: string }[];
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(finish, Math.max(0, ms));
    function finish(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    }
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export class ProductionWorker {
  private readonly concurrency: number;
  private readonly pollIntervalMs: number;
  private readonly maxSteps: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly active = new Set<string>();
  private processed = 0;
  private failed = 0;
  private skipped = 0;
  private errors = 0;

  constructor(private readonly options: ProductionWorkerOptions) {
    this.concurrency = Math.max(1, Math.min(64, Math.trunc(options.concurrency)));
    this.pollIntervalMs = Math.max(100, Math.trunc(options.pollIntervalMs));
    this.maxSteps = Math.max(1, Math.min(64, Math.trunc(options.maxSteps)));
    this.sleep = options.sleep ?? abortableSleep;
  }

  get activeRunIds(): string[] {
    return [...this.active];
  }

  get stopped(): boolean {
    return this.options.signal?.aborted === true;
  }

  /** One poll/claim cycle: advances up to `concurrency` different runs in parallel. */
  async tick(): Promise<ProductionWorkerCycle> {
    const cycle: ProductionWorkerCycle = { started: [], statuses: {}, errors: [] };
    if (this.stopped) return cycle;

    let candidates: string[] = [];
    try {
      candidates = await this.options.listRunIds(this.concurrency * 4);
    } catch (error) {
      this.errors += 1;
      this.options.onError?.(error, { phase: "list" });
      return cycle;
    }

    const batch: string[] = [];
    for (const runId of candidates) {
      if (this.active.has(runId)) continue;
      if (batch.includes(runId)) continue;
      batch.push(runId);
      if (batch.length >= this.concurrency) break;
    }

    await Promise.all(
      batch.map(async (runId) => {
        this.active.add(runId);
        cycle.started.push(runId);
        try {
          const result = await this.options.advance(runId, this.options.workerId, {
            maxSteps: this.maxSteps,
          });
          cycle.statuses[runId] = result.status;
          if (result.status === "failed") {
            this.failed += 1;
            try {
              await this.options.onFailedRun?.(runId, result);
            } catch (error) {
              this.errors += 1;
              this.options.onError?.(error, { phase: "onFailedRun", runId });
            }
          } else if (result.status === "locked" || result.status === "missing") {
            this.skipped += 1;
          } else {
            this.processed += 1;
          }
        } catch (error) {
          this.errors += 1;
          const message = error instanceof Error ? error.message : String(error);
          cycle.errors.push({ runId, message });
          this.options.onError?.(error, { phase: "advance", runId });
        } finally {
          this.active.delete(runId);
        }
      }),
    );

    try {
      await this.options.onCycle?.({
        workerId: this.options.workerId,
        activeRuns: this.activeRunIds,
        processed: this.processed,
        failed: this.failed,
        skipped: this.skipped,
        errors: this.errors,
      });
    } catch (error) {
      this.errors += 1;
      this.options.onError?.(error, { phase: "onCycle" });
    }
    return cycle;
  }

  /** Polls until aborted; graceful shutdown waits for the in-flight cycle to finish. */
  async run(): Promise<void> {
    while (!this.stopped) {
      await this.tick();
      if (this.stopped) break;
      await this.sleep(this.pollIntervalMs, this.options.signal);
    }
  }
}
