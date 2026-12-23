import { describe, expect, it } from "vitest";
import {
  CapabilityError,
  type Capability,
  type CapabilityContext,
  type CapabilityResult,
} from "../capabilities";
import { ProductionOrchestrator, computeProgress } from "../engine";
import { productionBriefSchema, validateStageGraph, type ProductionStageRecord } from "../schema";
import { MemoryProductionStore, fakeCapability, makeRegistry, makeRun, makeStage } from "./helpers";

function setup(stages: ProductionStageRecord[], capabilities: Capability[]) {
  const store = new MemoryProductionStore();
  store.addRun(makeRun());
  for (const stage of stages) store.addStage(stage);
  const registry = makeRegistry(capabilities);
  const orchestrator = new ProductionOrchestrator(store, registry, { maxSteps: 20 });
  return { store, registry, orchestrator };
}

function fullStages(runId = "run-1"): ProductionStageRecord[] {
  return [
    makeStage(runId, "brief", "creative_brief", "brief.compile"),
    makeStage(runId, "script", "script", "text.generate", { dependsOn: ["brief"] }),
    makeStage(runId, "assets", "assets", "image.generate", {
      dependsOn: ["script"],
      required: false,
    }),
    makeStage(runId, "editing", "editing", "composition.assemble", {
      dependsOn: ["script", "assets"],
    }),
    makeStage(runId, "render", "render", "video.render", { dependsOn: ["editing"] }),
    makeStage(runId, "delivery", "delivery", "delivery.package", { dependsOn: ["render"] }),
  ];
}

describe("ProductionOrchestrator", () => {
  it("runs a dependency graph in order and finishes in awaiting_review", async () => {
    const calls: string[] = [];
    const caps = [
      "brief.compile",
      "text.generate",
      "image.generate",
      "composition.assemble",
      "video.render",
      "delivery.package",
    ].map((id) =>
      fakeCapability(id, id.startsWith("image") ? "image" : "text", {
        execute: async () => {
          calls.push(id);
          if (id === "delivery.package") {
            return {
              status: "succeeded",
              output: {
                deliverables: [
                  { kind: "video", title: "Final video", bucket: "renders", path: "run/final.mp4" },
                ],
              },
            };
          }
          return {
            status: "succeeded",
            output: { capability: id },
            provider: "fixture",
            model: "fixture-1",
          };
        },
      }),
    );
    const { store, orchestrator } = setup(fullStages(), caps);

    const result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("awaiting_review");
    expect(result.progress).toBe(1);
    expect(calls).toEqual([
      "brief.compile",
      "text.generate",
      "image.generate",
      "composition.assemble",
      "video.render",
      "delivery.package",
    ]);
    expect(store.statuses("run-1")).toEqual({
      brief: "succeeded",
      script: "succeeded",
      assets: "succeeded",
      editing: "succeeded",
      render: "succeeded",
      delivery: "succeeded",
    });
    const run = await store.getRun("run-1");
    expect(run?.status).toBe("awaiting_review");
    expect(run?.deliverables).toHaveLength(1);
    expect(run?.deliverables[0]?.kind).toBe("video");
    expect(run?.error).toBeNull();
    expect(run?.finishedAt).toBeTruthy();
    // Every stage recorded timings and a provider where one was returned.
    const brief = store.stage("run-1", "brief");
    expect(brief.startedAt).toBeTruthy();
    expect(brief.finishedAt).toBeTruthy();
    expect(brief.provider).toBe("fixture");
    expect(brief.model).toBe("fixture-1");
    // Structured history was persisted.
    const types = store.events.map((event) => event.type);
    expect(types).toContain("stage.started");
    expect(types).toContain("stage.succeeded");
    expect(types).toContain("run.awaiting_review");
    // No auto-publish state exists: awaiting_review is the terminal state.
    expect(run?.status).not.toBe("published");
  });

  it("skips unavailable optional and conditional stages without failing the run", async () => {
    const executed: string[] = [];
    const stages = [
      makeStage("run-1", "research", "research", "research.web", {
        required: false,
        condition: { capability: "research.web" },
      }),
      makeStage("run-1", "brief", "creative_brief", "brief.compile"),
      makeStage("run-1", "script", "script", "text.generate", { dependsOn: ["brief"] }),
      makeStage("run-1", "assets", "assets", "image.generate", {
        dependsOn: ["script"],
        required: false,
      }),
      makeStage("run-1", "scene", "scene_production", "video.generate", {
        dependsOn: ["script"],
        required: false,
        condition: { capability: "video.generate" },
      }),
      makeStage("run-1", "delivery", "delivery", "delivery.package", {
        dependsOn: ["script", "assets", "scene"],
      }),
    ];
    const caps = [
      fakeCapability("brief.compile", "text", {
        execute: async () => {
          executed.push("brief.compile");
          return { status: "succeeded", output: {} };
        },
      }),
      fakeCapability("text.generate", "text", {
        execute: async () => {
          executed.push("text.generate");
          return { status: "succeeded", output: {} };
        },
      }),
      fakeCapability("image.generate", "image", { available: false }),
      fakeCapability("research.web", "discovery", { available: false }),
      fakeCapability("video.generate", "video", { available: false }),
      fakeCapability("delivery.package", "text", {
        execute: async () => {
          executed.push("delivery.package");
          return {
            status: "succeeded",
            output: {
              deliverables: [{ kind: "storyboard", title: "Storyboard" }],
            },
          };
        },
      }),
    ];
    const { store, orchestrator } = setup(stages, caps);
    const result = await orchestrator.advance("run-1");
    expect(result.status).toBe("awaiting_review");
    expect(executed).toEqual(["brief.compile", "text.generate", "delivery.package"]);
    const statuses = store.statuses("run-1");
    expect(statuses.research).toBe("skipped");
    expect(statuses.assets).toBe("skipped");
    expect(statuses.scene).toBe("skipped");
    expect(statuses.delivery).toBe("succeeded");
    expect(String(store.stage("run-1", "research").output?.reason)).toContain("research.web");
    expect(String(store.stage("run-1", "assets").output?.reason)).toContain("image.generate");
    expect(store.events.some((event) => event.type === "stage.skipped")).toBe(true);
  });

  it("fails a required stage when its capability is unavailable and retries after it recovers", async () => {
    let imageAvailable = false;
    const calls: string[] = [];
    const stages = [
      makeStage("run-1", "assets", "assets", "image.generate"),
      makeStage("run-1", "delivery", "delivery", "delivery.package", { dependsOn: ["assets"] }),
    ];
    const caps = [
      fakeCapability("image.generate", "image", {
        available: () => imageAvailable,
        execute: async () => {
          calls.push("image");
          return { status: "succeeded", output: { generated: 1 } };
        },
      }),
      fakeCapability("delivery.package", "text", {
        execute: async () => {
          calls.push("delivery");
          return {
            status: "succeeded",
            output: { deliverables: [{ kind: "video", title: "Final" }] },
          };
        },
      }),
    ];
    const { store, orchestrator } = setup(stages, caps);

    const failed = await orchestrator.advance("run-1");
    expect(failed.status).toBe("failed");
    expect(calls).toEqual([]);
    const assets = store.stage("run-1", "assets");
    expect(assets.status).toBe("failed");
    expect(assets.error).toContain("image.generate");
    expect(assets.errorRetryable).toBe(false);
    expect(store.stage("run-1", "delivery").status).toBe("pending");
    const runAfterFail = await store.getRun("run-1");
    expect(runAfterFail?.status).toBe("failed");
    expect(runAfterFail?.error).toContain("image.generate");

    // Manual retry is refused on a stage that cannot be retried? assets is failed -> allowed.
    imageAvailable = true;
    const retry = await orchestrator.retryStage("run-1", "assets");
    expect(retry).toEqual({ ok: true });
    expect((await store.getRun("run-1"))?.status).toBe("running");
    const recovered = await orchestrator.advance("run-1", "worker-b");
    expect(recovered.status).toBe("awaiting_review");
    expect(calls).toEqual(["image", "delivery"]);
    expect((await store.getRun("run-1"))?.error).toBeNull();
  });

  it("retries retryable failures up to maxAttempts, then fails; manual retry succeeds later", async () => {
    let flaky = true;
    let attempts = 0;
    const stage = makeStage("run-1", "script", "script", "text.generate", { maxAttempts: 2 });
    const caps = [
      fakeCapability("text.generate", "text", {
        execute: async () => {
          attempts += 1;
          if (flaky) throw new CapabilityError("Provider timed out.", true);
          return { status: "succeeded", output: { script: "final" } };
        },
      }),
    ];
    const { store, orchestrator } = setup([stage], caps);

    const first = await orchestrator.advance("run-1");
    expect(first.status).toBe("running");
    expect(attempts).toBe(1);
    let record = store.stage("run-1", "script");
    expect(record.status).toBe("pending");
    expect(record.attempt).toBe(1);
    expect(record.error).toContain("Provider timed out");
    expect(record.errorRetryable).toBe(true);
    expect(store.events.some((event) => event.type === "stage.retry_scheduled")).toBe(true);

    const second = await orchestrator.advance("run-1");
    expect(second.status).toBe("failed");
    expect(attempts).toBe(2);
    record = store.stage("run-1", "script");
    expect(record.status).toBe("failed");
    expect(record.attempt).toBe(2);

    flaky = false;
    expect(await orchestrator.retryStage("run-1", "script")).toEqual({ ok: true });
    record = store.stage("run-1", "script");
    expect(record.status).toBe("pending");
    expect(record.attempt).toBe(0);
    const third = await orchestrator.advance("run-1");
    expect(third.status).toBe("awaiting_review");
    expect(store.stage("run-1", "script").attempt).toBe(1);
    expect(store.stage("run-1", "script").output).toEqual({ script: "final" });
  });

  it("does not retry non-retryable failures", async () => {
    let calls = 0;
    const caps = [
      fakeCapability("text.generate", "text", {
        execute: async () => {
          calls += 1;
          throw new CapabilityError("Invalid brief.", false);
        },
      }),
    ];
    const { store, orchestrator } = setup(
      [makeStage("run-1", "script", "script", "text.generate", { maxAttempts: 3 })],
      caps,
    );
    const result = await orchestrator.advance("run-1");
    expect(result.status).toBe("failed");
    expect(calls).toBe(1);
    const stage = store.stage("run-1", "script");
    expect(stage.attempt).toBe(1);
    expect(stage.errorRetryable).toBe(false);
    expect(store.events.some((event) => event.type === "stage.retry_scheduled")).toBe(false);
  });

  it("polls pending work with persisted output and resumes without repeating completed stages", async () => {
    let firstStageCalls = 0;
    let renderCalls = 0;
    const renderInputs: Array<Record<string, unknown> | null> = [];
    const stages = [
      makeStage("run-1", "brief", "creative_brief", "brief.compile"),
      makeStage("run-1", "render", "render", "video.render", { dependsOn: ["brief"] }),
      makeStage("run-1", "delivery", "delivery", "delivery.package", { dependsOn: ["render"] }),
    ];
    const caps = [
      fakeCapability("brief.compile", "text", {
        execute: async () => {
          firstStageCalls += 1;
          return { status: "succeeded", output: { brief: "ok" } };
        },
      }),
      fakeCapability("video.render", "render", {
        execute: async (context) => {
          renderCalls += 1;
          renderInputs.push(context.previousOutput);
          if (renderCalls === 1) {
            return {
              status: "pending",
              output: { jobId: "job-123", status: "queued" },
              message: "Render queued.",
            };
          }
          return {
            status: "succeeded",
            output: { jobId: "job-123", status: "succeeded", outputPath: "renders/final.mp4" },
          };
        },
      }),
      fakeCapability("delivery.package", "text", {
        execute: async () => ({
          status: "succeeded",
          output: {
            deliverables: [{ kind: "video", title: "Final", renderJobId: "job-123" }],
          },
        }),
      }),
    ];
    const { store, orchestrator } = setup(stages, caps);

    const first = await orchestrator.advance("run-1");
    expect(first.status).toBe("running");
    expect(first.waiting).toEqual(["render"]);
    expect(store.stage("run-1", "render").status).toBe("waiting");
    expect(store.stage("run-1", "render").attempt).toBe(1);
    expect(store.stage("run-1", "delivery").status).toBe("pending");
    expect(renderCalls).toBe(1);

    // A brand-new orchestrator (simulating a server restart) resumes from the DB state.
    const restarted = new ProductionOrchestrator(store, makeRegistry(caps), { maxSteps: 20 });
    const second = await restarted.advance("run-1", "worker-after-restart");
    expect(second.status).toBe("awaiting_review");
    expect(firstStageCalls).toBe(1);
    expect(renderCalls).toBe(2);
    expect(renderInputs[1]).toEqual({ jobId: "job-123", status: "queued" });
    expect(store.stage("run-1", "render").attempt).toBe(1);
    expect(store.stage("run-1", "render").status).toBe("succeeded");
    expect(store.statuses("run-1")).toEqual({
      brief: "succeeded",
      render: "succeeded",
      delivery: "succeeded",
    });
  });

  it("cancels before execution and during execution", async () => {
    // Case 1: cancel while nothing is running.
    const pendingStage = makeStage("run-1", "brief", "creative_brief", "brief.compile");
    let executed = 0;
    const caps = [
      fakeCapability("brief.compile", "text", {
        execute: async () => {
          executed += 1;
          return { status: "succeeded", output: {} };
        },
      }),
    ];
    const firstSetup = setup([pendingStage], caps);
    const cancelResult = await firstSetup.orchestrator.cancel("run-1");
    expect(cancelResult).toEqual({ status: "canceled" });
    expect(firstSetup.store.stage("run-1", "brief").status).toBe("canceled");
    expect((await firstSetup.store.getRun("run-1"))?.status).toBe("canceled");
    const afterCancel = await firstSetup.orchestrator.advance("run-1");
    expect(afterCancel.status).toBe("canceled");
    expect(executed).toBe(0);

    // Case 2: cancel requested from inside a running stage.
    const holder: { orchestrator?: ProductionOrchestrator } = {};
    let secondStageCalled = false;
    const stages = [
      makeStage("run-1", "brief", "creative_brief", "brief.compile"),
      makeStage("run-1", "script", "script", "text.generate", { dependsOn: ["brief"] }),
    ];
    const duringCaps = [
      fakeCapability("brief.compile", "text", {
        execute: async () => {
          await holder.orchestrator!.cancel("run-1");
          return { status: "succeeded", output: {} };
        },
      }),
      fakeCapability("text.generate", "text", {
        execute: async () => {
          secondStageCalled = true;
          return { status: "succeeded", output: {} };
        },
      }),
    ];
    const secondSetup = setup(stages, duringCaps);
    holder.orchestrator = secondSetup.orchestrator;
    const result = await secondSetup.orchestrator.advance("run-1");
    expect(result.status).toBe("canceled");
    expect(secondStageCalled).toBe(false);
    expect(secondSetup.store.stage("run-1", "brief").status).toBe("succeeded");
    expect(secondSetup.store.stage("run-1", "script").status).toBe("canceled");
    expect((await secondSetup.store.getRun("run-1"))?.status).toBe("canceled");
    expect((await secondSetup.store.getRun("run-1"))?.finishedAt).toBeTruthy();
  });

  it("recovers a stale running stage and a stale run lock", async () => {
    const now = Date.now();
    const old = new Date(now - 10 * 60_000).toISOString();
    const run = makeRun({ status: "running", lockedBy: "dead-worker", lockedAt: old });
    const stale = makeStage("run-1", "brief", "creative_brief", "brief.compile", {
      status: "running",
      attempt: 1,
      maxAttempts: 2,
      startedAt: old,
    });
    const store = new MemoryProductionStore();
    store.addRun(run);
    store.addStage(stale);
    let calls = 0;
    const registry = makeRegistry([
      fakeCapability("brief.compile", "text", {
        execute: async () => {
          calls += 1;
          return { status: "succeeded", output: { recovered: true } };
        },
      }),
    ]);
    const orchestrator = new ProductionOrchestrator(store, registry, {
      staleStageMs: 60_000,
      lockTtlMs: 60_000,
      maxSteps: 10,
    });
    const result = await orchestrator.advance("run-1", "new-worker");
    expect(result.status).toBe("awaiting_review");
    expect(calls).toBe(1);
    const brief = store.stage("run-1", "brief");
    expect(brief.status).toBe("succeeded");
    expect(brief.attempt).toBe(2);
    expect(store.events.some((event) => event.type === "stage.recovered")).toBe(true);
    expect((await store.getRun("run-1"))?.lockedBy).toBeNull();
  });

  it("returns locked while another executor holds a fresh run lock", async () => {
    const now = Date.now();
    const store = new MemoryProductionStore();
    store.addRun(
      makeRun({ status: "running", lockedBy: "other", lockedAt: new Date(now).toISOString() }),
    );
    store.addStage(makeStage("run-1", "brief", "creative_brief", "brief.compile"));
    let calls = 0;
    const registry = makeRegistry([
      fakeCapability("brief.compile", "text", {
        execute: async () => {
          calls += 1;
          return { status: "succeeded", output: {} };
        },
      }),
    ]);
    const orchestrator = new ProductionOrchestrator(store, registry);
    const result = await orchestrator.advance("run-1", "worker");
    expect(result.status).toBe("locked");
    expect(calls).toBe(0);
    expect(store.stage("run-1", "brief").status).toBe("pending");
  });

  it("marks stages blocked by a failed dependency as skipped", async () => {
    const store = new MemoryProductionStore();
    store.addRun(makeRun({ status: "running" }));
    store.addStage(
      makeStage("run-1", "script", "script", "text.generate", {
        status: "failed",
        error: "Earlier failure",
        finishedAt: new Date().toISOString(),
      }),
    );
    store.addStage(
      makeStage("run-1", "delivery", "delivery", "delivery.package", { dependsOn: ["script"] }),
    );
    const registry = makeRegistry([
      fakeCapability("delivery.package", "text", {
        execute: async () => {
          throw new Error("should not run");
        },
      }),
    ]);
    const orchestrator = new ProductionOrchestrator(store, registry);
    const result = await orchestrator.advance("run-1");
    expect(result.status).toBe("failed");
    const delivery = store.stage("run-1", "delivery");
    expect(delivery.status).toBe("skipped");
    expect(delivery.output).toMatchObject({ blockedBy: "script" });
  });

  it("regenerates a stage and its dependents without re-running earlier stages", async () => {
    const calls: string[] = [];
    const capabilities = [
      "brief.compile",
      "text.generate",
      "image.generate",
      "composition.assemble",
      "video.render",
      "delivery.package",
    ].map((id) =>
      fakeCapability(id, "text", {
        execute: async () => {
          calls.push(id);
          if (id === "image.generate") {
            return {
              status: "succeeded",
              output: { images: [`version-${calls.filter((c) => c === id).length}`] },
            };
          }
          if (id === "delivery.package") {
            return {
              status: "succeeded",
              output: { deliverables: [{ kind: "video", title: "Final" }] },
            };
          }
          return { status: "succeeded", output: { capability: id } };
        },
      }),
    );
    const { store, orchestrator } = setup(fullStages(), capabilities);
    expect((await orchestrator.advance("run-1")).status).toBe("awaiting_review");
    const before = { ...store.statuses("run-1") };

    // Retry is only for failed/skipped stages; a succeeded stage must be regenerated.
    expect(await orchestrator.retryStage("run-1", "assets")).toMatchObject({ ok: false });

    expect(await orchestrator.regenerateStage("run-1", "assets")).toEqual({ ok: true });
    const afterReset = store.statuses("run-1");
    expect(afterReset).toEqual({
      brief: "succeeded",
      script: "succeeded",
      assets: "pending",
      editing: "pending",
      render: "pending",
      delivery: "pending",
    });
    expect(before.assets).toBe("succeeded");
    const runAfterReset = await store.getRun("run-1");
    expect(runAfterReset?.status).toBe("running");
    expect(runAfterReset?.deliverables).toEqual([]);
    const callCountBeforeAdvance = calls.length;

    expect((await orchestrator.advance("run-1")).status).toBe("awaiting_review");
    expect(calls.slice(callCountBeforeAdvance)).toEqual([
      "image.generate",
      "composition.assemble",
      "video.render",
      "delivery.package",
    ]);
    expect(calls.filter((id) => id === "brief.compile")).toHaveLength(1);
    expect(calls.filter((id) => id === "text.generate")).toHaveLength(1);
    expect(calls.filter((id) => id === "image.generate")).toHaveLength(2);
    expect(store.stage("run-1", "assets").output).toEqual({ images: ["version-2"] });
  });

  it("computes progress and validates dependency graphs", () => {
    const stages = [
      makeStage("run-1", "a", "creative_brief", "x", { status: "succeeded" }),
      makeStage("run-1", "b", "script", "x", { status: "pending" }),
      makeStage("run-1", "c", "editing", "x", { status: "waiting" }),
      makeStage("run-1", "d", "delivery", "x", { status: "skipped" }),
    ];
    expect(computeProgress(stages)).toBe(0.625);
    expect(computeProgress([])).toBe(0);

    expect(
      validateStageGraph([
        { key: "a", dependsOn: [] },
        { key: "b", dependsOn: ["a"] },
      ]),
    ).toEqual([]);
    expect(
      validateStageGraph([
        { key: "a", dependsOn: [] },
        { key: "a", dependsOn: [] },
      ]).join(" "),
    ).toContain('Duplicate stage key "a"');
    expect(validateStageGraph([{ key: "a", dependsOn: ["missing"] }]).join(" ")).toContain(
      'unknown stage "missing"',
    );
    expect(validateStageGraph([{ key: "a", dependsOn: ["a"] }]).join(" ")).toContain(
      "depends on itself",
    );
    const cycle = validateStageGraph([
      { key: "a", dependsOn: ["b"] },
      { key: "b", dependsOn: ["a"] },
    ]);
    expect(cycle.length).toBeGreaterThan(0);
    expect(cycle.join(" ")).toContain("Dependency cycle");
  });

  it("applies brief defaults and rejects too-short topics", () => {
    const brief = productionBriefSchema.parse({ topic: "AI basics" });
    expect(brief.durationSeconds).toBe(60);
    // Stage handlers receive the validated run brief and can read profile-like flags.
    expect(brief.includeImages).toBe(true);
    expect(() => productionBriefSchema.parse({ topic: "AI" })).toThrow();
  });

  it("propagates a wait and records usage/cost only from reported values", async () => {
    const stage = makeStage("run-1", "script", "script", "text.generate", { maxAttempts: 3 });
    const caps = [
      fakeCapability("text.generate", "text", {
        execute: async (context: CapabilityContext): Promise<CapabilityResult> => {
          expect(context.workspaceId).toBe("ws-1");
          expect(context.projectId).toBe("proj-1");
          return {
            status: "succeeded",
            output: { text: "hello" },
            provider: "openai",
            model: "gpt-4o-mini",
            usage: [
              {
                provider: "openai",
                model: "gpt-4o-mini",
                operation: "text.generate",
                unit: "tokens",
                input: 100,
                output: 50,
                costUsd: 0.001,
              },
              {
                provider: "fixture",
                model: null,
                operation: "text.generate",
                unit: "images",
                input: 0,
                output: 2,
                costUsd: null,
              },
            ],
          };
        },
      }),
    ];
    const { store, orchestrator } = setup([stage], caps);
    await orchestrator.advance("run-1");
    const record = store.stage("run-1", "script");
    expect(record.usage).toHaveLength(2);
    expect(record.costUsd).toBe(0.001);
    expect(record.provider).toBe("openai");
    expect(record.model).toBe("gpt-4o-mini");
  });
});
