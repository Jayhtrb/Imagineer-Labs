import { describe, expect, it } from "vitest";
import type { AdvanceResult } from "../engine";
import { ProductionWorker } from "../worker";

function result(status: AdvanceResult["status"]): AdvanceResult {
  return { status, executed: [], waiting: [], failed: [], progress: 0 };
}

describe("ProductionWorker", () => {
  it("processes at most `concurrency` runs per cycle without starting the same run twice", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    const started: string[] = [];
    const releases: Array<() => void> = [];
    const store = new Map<string, (() => void)[]>();
    let listCalls = 0;
    const worker = new ProductionWorker({
      workerId: "w-1",
      concurrency: 2,
      pollIntervalMs: 1000,
      maxSteps: 4,
      listRunIds: async () => {
        listCalls += 1;
        return listCalls === 1 ? ["a", "b", "c", "a"] : ["c"];
      },
      advance: async (runId) => {
        started.push(runId);
        if (runId !== "c") {
          concurrent += 1;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          await new Promise<void>((resolve) => {
            const list = store.get(runId) ?? [];
            list.push(resolve);
            store.set(runId, list);
            releases.push(resolve);
          });
          concurrent -= 1;
        }
        return result("running");
      },
      sleep: async () => {},
    });

    const cyclePromise = worker.tick();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(started).toEqual(["a", "b"]);
    expect(worker.activeRunIds.sort()).toEqual(["a", "b"]);
    expect(maxConcurrent).toBe(2);
    for (const release of releases) release();
    const cycle = await cyclePromise;
    expect(cycle.started).toEqual(["a", "b"]);
    expect(Object.keys(cycle.statuses).sort()).toEqual(["a", "b"]);
    expect(worker.activeRunIds).toEqual([]);

    // Next cycle picks up the remaining candidate; completed/finished runs are still listed by the fake queue.
    await worker.tick();
    expect(started).toEqual(["a", "b", "c"]);
  });

  it("reports failed runs to onFailedRun and records errors without crashing", async () => {
    const failed: string[] = [];
    const errors: string[] = [];
    const worker = new ProductionWorker({
      workerId: "w-1",
      concurrency: 3,
      pollIntervalMs: 1000,
      maxSteps: 4,
      listRunIds: async () => ["fail-run", "throw-run", "ok-run"],
      advance: async (runId) => {
        if (runId === "throw-run") throw new Error("database unavailable");
        if (runId === "fail-run") return result("failed");
        return result("awaiting_review");
      },
      onFailedRun: async (runId) => {
        failed.push(runId);
      },
      onError: (error, info) => {
        errors.push(
          `${info.phase}:${error instanceof Error ? error.message : "unknown"}:${info.runId ?? ""}`,
        );
      },
      sleep: async () => {},
    });
    const cycle = await worker.tick();
    expect(failed).toEqual(["fail-run"]);
    expect(cycle.errors).toEqual([{ runId: "throw-run", message: "database unavailable" }]);
    expect(errors).toContain("advance:database unavailable:throw-run");
    expect(cycle.statuses).toEqual({ "fail-run": "failed", "ok-run": "awaiting_review" });
  });

  it("survives a failing run listing and reports it through onError", async () => {
    const errors: string[] = [];
    const worker = new ProductionWorker({
      workerId: "w-1",
      concurrency: 1,
      pollIntervalMs: 1000,
      maxSteps: 4,
      listRunIds: async () => {
        throw new Error("queue read failed");
      },
      advance: async () => result("running"),
      onError: (error, info) => {
        errors.push(`${info.phase}:${error instanceof Error ? error.message : "unknown"}`);
      },
    });
    const cycle = await worker.tick();
    expect(cycle.started).toEqual([]);
    expect(errors).toEqual(["list:queue read failed"]);
  });

  it("stops claiming new work when aborted and finishes the current cycle gracefully", async () => {
    const controller = new AbortController();
    let listCalls = 0;
    let advances = 0;
    const worker = new ProductionWorker({
      workerId: "w-1",
      concurrency: 1,
      pollIntervalMs: 10,
      maxSteps: 4,
      signal: controller.signal,
      listRunIds: async () => {
        listCalls += 1;
        return ["a"];
      },
      advance: async () => {
        advances += 1;
        return result("running");
      },
      sleep: async () => {
        controller.abort();
      },
    });
    await worker.run();
    expect(listCalls).toBe(1);
    expect(advances).toBe(1);
    expect(worker.stopped).toBe(true);
    expect(worker.activeRunIds).toEqual([]);
  });

  it("calls onCycle with the worker heartbeat fields", async () => {
    const cycles: Array<{
      workerId: string;
      processed: number;
      failed: number;
      skipped: number;
      activeRuns: string[];
    }> = [];
    const worker = new ProductionWorker({
      workerId: "w-9",
      concurrency: 2,
      pollIntervalMs: 100,
      maxSteps: 2,
      listRunIds: async () => ["a", "b"],
      advance: async (runId) => (runId === "a" ? result("awaiting_review") : result("locked")),
      onCycle: (info) => {
        cycles.push(info);
      },
      sleep: async () => {},
    });
    await worker.tick();
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toMatchObject({
      workerId: "w-9",
      processed: 1,
      skipped: 1,
      failed: 0,
      activeRuns: [],
    });
  });
});
