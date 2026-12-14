import { describe, expect, it } from "vitest";
import { CapabilityError, type Capability } from "../capabilities";
import { ProductionOrchestrator } from "../engine";
import { productionBudgetSchema, type ProductionStageRecord } from "../schema";
import { makeRun, makeStage, MemoryProductionStore, makeRegistry, fakeCapability } from "./helpers";

function setup(
  stages: ProductionStageRecord[],
  capabilities: Capability[],
  budgetOverrides: Partial<Record<string, unknown>> = {},
  options: { maxSteps?: number } = {},
) {
  const store = new MemoryProductionStore();
  store.addRun(
    makeRun({
      budget: productionBudgetSchema.parse({ allowUnknownCosts: false, ...budgetOverrides }),
    }),
  );
  for (const stage of stages) store.addStage(stage);
  const registry = makeRegistry(capabilities);
  const orchestrator = new ProductionOrchestrator(store, registry, {
    maxSteps: options.maxSteps ?? 20,
  });
  return { store, registry, orchestrator };
}

describe("orchestrator budget controls", () => {
  it("stops before calling a provider when a cost cap is set and provider pricing is unknown", async () => {
    let called = 0;
    const caps = [
      fakeCapability("brief.compile", "text", {
        budget: { estimate: () => ({ costUsd: 0 }) },
      }),
      fakeCapability("image.generate", "image", {
        execute: async () => {
          called += 1;
          return {
            status: "succeeded",
            output: { ok: true },
            usage: [
              {
                provider: "fixture",
                model: "img",
                operation: "image.generate",
                unit: "images",
                input: 0,
                output: 1,
                costUsd: null,
              },
            ],
          };
        },
        // Per-image pricing is not modelled → cost cannot be verified.
        budget: { estimate: () => ({ costUsd: null, images: 1 }) },
      }),
    ];
    const { store, orchestrator } = setup(
      [
        makeStage("run-1", "brief", "creative_brief", "brief.compile"),
        makeStage("run-1", "assets", "assets", "image.generate", {
          dependsOn: ["brief"],
          required: false,
        }),
      ],
      caps,
      { maxCostUsd: 1 },
    );
    const result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("failed");
    expect(called).toBe(0);
    const assets = store.stage("run-1", "assets");
    expect(assets.status).toBe("failed");
    expect(assets.attempt).toBe(0);
    expect(assets.errorRetryable).toBe(false);
    expect(assets.error).toContain("Budget limit");
    expect(assets.error).toContain("pricing is unknown");
    expect(store.events.some((event) => event.type === "budget.blocked")).toBe(true);
    const run = await store.getRun("run-1");
    expect(run?.error).toContain("Budget limit");
    expect(run?.status).toBe("failed");
  });

  it("allows unknown-cost providers only when allowUnknownCosts is explicitly enabled", async () => {
    let called = 0;
    const caps = [
      fakeCapability("image.generate", "image", {
        execute: async () => {
          called += 1;
          return { status: "succeeded", output: { ok: true } };
        },
        budget: { estimate: () => ({ costUsd: null, images: 1 }) },
      }),
      fakeCapability("delivery.package", "text", {
        budget: { estimate: () => ({ costUsd: 0 }) },
        execute: async () => ({
          status: "succeeded",
          output: { deliverables: [{ kind: "video", title: "v" }] },
        }),
      }),
    ];
    const { store, orchestrator } = setup(
      [
        makeStage("run-1", "assets", "assets", "image.generate", { required: false }),
        makeStage("run-1", "delivery", "delivery", "delivery.package", { dependsOn: ["assets"] }),
      ],
      caps,
      { maxCostUsd: 0.5, allowUnknownCosts: true },
    );
    const result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("awaiting_review");
    expect(called).toBe(1);
    expect(store.events.some((event) => event.type === "budget.unknown_cost_allowed")).toBe(true);
  });

  it("blocks when committed known cost plus the next invocation would exceed the cap", async () => {
    let imageCalled = 0;
    const caps = [
      fakeCapability("text.generate", "text", {
        execute: async () => ({
          status: "succeeded",
          output: { text: "script" },
          usage: [
            {
              provider: "fixture",
              model: "llm",
              operation: "text.generate",
              unit: "tokens",
              input: 100,
              output: 100,
              costUsd: 0.008,
            },
          ],
        }),
        budget: { estimate: () => ({ costUsd: 0.008, tokens: 200 }) },
      }),
      fakeCapability("image.generate", "image", {
        execute: async () => {
          imageCalled += 1;
          return { status: "succeeded", output: { ok: true } };
        },
        budget: { estimate: () => ({ costUsd: 0.005, images: 1 }) },
      }),
    ];
    const { store, orchestrator } = setup(
      [
        makeStage("run-1", "script", "script", "text.generate"),
        makeStage("run-1", "assets", "assets", "image.generate", {
          dependsOn: ["script"],
          required: false,
        }),
      ],
      caps,
      { maxCostUsd: 0.01 },
    );
    const result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("failed");
    expect(imageCalled).toBe(0);
    const script = store.stage("run-1", "script");
    expect(script.status).toBe("succeeded");
    expect(script.costUsd).toBe(0.008);
    const assets = store.stage("run-1", "assets");
    expect(assets.status).toBe("failed");
    expect(assets.error).toContain("would exceed maxCostUsd=0.01");
  });

  it("enforces image unit limits across repeated invocations and never starts one image over the cap", async () => {
    let calls = 0;
    const caps = [
      fakeCapability("image.generate", "image", {
        execute: async () => {
          calls += 1;
          return {
            status: "pending",
            output: { generated: calls },
            usage: [
              {
                provider: "fixture",
                model: "img",
                operation: "image.generate",
                unit: "images",
                input: 0,
                output: 1,
                costUsd: null,
              },
            ],
          };
        },
        budget: { estimate: () => ({ costUsd: 0, images: 1 }) },
      }),
    ];
    const { store, orchestrator } = setup(
      [makeStage("run-1", "assets", "assets", "image.generate", { required: false })],
      caps,
      { maxImages: 2 },
    );
    let result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("running");
    result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("running");
    expect(store.stage("run-1", "assets").status).toBe("waiting");
    expect(calls).toBe(2);

    result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("failed");
    expect(calls).toBe(2);
    const assets = store.stage("run-1", "assets");
    expect(assets.status).toBe("failed");
    expect(assets.error).toContain("maxImages=2");
    expect(store.events.some((event) => event.type === "budget.blocked")).toBe(true);
  });

  it("enforces token and narration-character limits using committed usage", async () => {
    const caps = [
      fakeCapability("text.generate", "text", {
        execute: async () => ({
          status: "succeeded",
          output: { text: "hi" },
          usage: [
            {
              provider: "fixture",
              model: "llm",
              operation: "text.generate",
              unit: "tokens",
              input: 60,
              output: 40,
              costUsd: 0.001,
            },
          ],
        }),
        budget: { estimate: () => ({ costUsd: 0, tokens: 100 }) },
      }),
      fakeCapability("audio.narration", "audio", {
        budget: { estimate: () => ({ costUsd: 0, characters: 200 }) },
        execute: async () => ({ status: "succeeded", output: { segments: [] } }),
      }),
    ];
    const { store, orchestrator } = setup(
      [
        makeStage("run-1", "script", "script", "text.generate"),
        makeStage("run-1", "narration", "narration", "audio.narration", {
          dependsOn: ["script"],
          required: false,
        }),
      ],
      caps,
      { maxTokens: 100, maxNarrationCharacters: 150 },
    );
    const result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("failed");
    expect(store.stage("run-1", "script").status).toBe("succeeded");
    const narration = store.stage("run-1", "narration");
    expect(narration.status).toBe("failed");
    expect(narration.error).toContain("maxNarrationCharacters=150");
  });

  it("uses the injected invocation adapter instead of direct registry invocation", async () => {
    const invoked: string[] = [];
    const caps = [fakeCapability("brief.compile", "text")];
    const store = new MemoryProductionStore();
    store.addRun(makeRun());
    store.addStage(makeStage("run-1", "brief", "creative_brief", "brief.compile"));
    const registry = makeRegistry(caps);
    const orchestrator = new ProductionOrchestrator(store, registry, {
      maxSteps: 4,
      invokeCapability: async (id) => {
        invoked.push(id);
        return { status: "succeeded", output: { adapted: true } };
      },
    });
    const result = await orchestrator.advance("run-1", "worker-a");
    expect(invoked).toEqual(["brief.compile"]);
    expect(store.stage("run-1", "brief").output).toEqual({ adapted: true });
    expect(result.status).toBe("awaiting_review");
  });

  it("includes carried-over planning/fallback usage in committed budget", async () => {
    const caps = [
      fakeCapability("brief.compile", "text", {
        budget: { estimate: () => ({ costUsd: 0.005 }) },
      }),
    ];
    const { store, orchestrator } = setup(
      [makeStage("run-1", "brief", "creative_brief", "brief.compile")],
      caps,
      { maxCostUsd: 0.01 },
    );
    await store.updateRun("run-1", {
      budgetCarryover: [
        {
          provider: "openai",
          model: "gpt-4.1-mini",
          operation: "planning.blueprint",
          unit: "tokens",
          input: 100,
          output: 100,
          costUsd: 0.008,
        },
      ],
    });
    const result = await orchestrator.advance("run-1", "worker-a");
    expect(result.status).toBe("failed");
    expect(store.stage("run-1", "brief").error).toContain("would exceed maxCostUsd=0.01");
    expect(store.events.some((event) => event.type === "budget.blocked")).toBe(true);
  });

  it("blocks committed unpriced usage under a cost cap unless unknown costs are allowed", async () => {
    const caps = [fakeCapability("brief.compile", "text")];
    const { store, orchestrator } = setup(
      [makeStage("run-1", "brief", "creative_brief", "brief.compile")],
      caps,
      { maxCostUsd: 1 },
    );
    await store.updateRun("run-1", {
      budgetCarryover: [
        {
          provider: "openai",
          model: "gpt-4.1-mini",
          operation: "planning",
          unit: "tokens",
          input: 50,
          output: 50,
          costUsd: null,
        },
      ],
    });
    const blocked = await orchestrator.advance("run-1", "worker-a");
    expect(blocked.status).toBe("failed");
    expect(store.stage("run-1", "brief").error).toContain("committed usage already includes");

    const allowed = setup([makeStage("run-1", "brief", "creative_brief", "brief.compile")], caps, {
      maxCostUsd: 1,
      allowUnknownCosts: true,
    });
    await allowed.store.updateRun("run-1", {
      budgetCarryover: [
        {
          provider: "openai",
          model: "gpt-4.1-mini",
          operation: "planning",
          unit: "tokens",
          input: 50,
          output: 50,
          costUsd: null,
        },
      ],
    });
    const ok = await allowed.orchestrator.advance("run-1", "worker-a");
    expect(ok.status).toBe("awaiting_review");
    expect(allowed.store.events.some((event) => event.type === "budget.unknown_cost_allowed")).toBe(
      true,
    );
  });

  it("reserves the estimate for prior failed attempts so retries cannot bypass the budget", async () => {
    let calls = 0;
    const caps = [
      fakeCapability("image.generate", "image", {
        budget: { estimate: () => ({ costUsd: 0.01, images: 1 }) },
        execute: async () => {
          calls += 1;
          throw new CapabilityError("transient provider failure", true, "transient");
        },
      }),
    ];
    const { store, orchestrator } = setup(
      [
        makeStage("run-1", "assets", "assets", "image.generate", {
          required: false,
          maxAttempts: 2,
        }),
      ],
      caps,
      { maxCostUsd: 0.015 },
    );
    const first = await orchestrator.advance("run-1", "worker-a");
    expect(first.status).toBe("running");
    expect(store.stage("run-1", "assets").status).toBe("pending");
    expect(calls).toBe(1);
    const second = await orchestrator.advance("run-1", "worker-a");
    expect(second.status).toBe("failed");
    expect(calls).toBe(1);
    expect(store.stage("run-1", "assets").error).toContain("would exceed maxCostUsd=0.015");
    expect(store.stage("run-1", "assets").error).toContain("retry reservation");
  });

  it("blocks mock/test provider results unless the run explicitly allows test providers", async () => {
    const mockCapability = () =>
      fakeCapability("brief.compile", "text", {
        execute: async () => ({
          status: "succeeded",
          output: { ok: true },
          provider: "mock",
          model: "mock-v1",
        }),
      });
    const blocked = setup(
      [makeStage("run-1", "brief", "creative_brief", "brief.compile")],
      [mockCapability()],
    );
    const blockedResult = await blocked.orchestrator.advance("run-1", "worker-a");
    expect(blockedResult.status).toBe("failed");
    expect(blocked.store.stage("run-1", "brief").error).toContain("Test/mock provider output");
    expect(blocked.store.events.some((event) => event.type === "test_provider.blocked")).toBe(true);

    const allowed = setup(
      [makeStage("run-1", "brief", "creative_brief", "brief.compile")],
      [mockCapability()],
    );
    const current = await allowed.store.getRun("run-1");
    await allowed.store.updateRun("run-1", {
      brief: { ...current!.brief, allowTestProviders: true },
    });
    const allowedResult = await allowed.orchestrator.advance("run-1", "worker-a");
    expect(allowedResult.status).toBe("awaiting_review");
    expect(allowed.store.events.some((event) => event.type === "test_provider.allowed")).toBe(true);
  });
});
