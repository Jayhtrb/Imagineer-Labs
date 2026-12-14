import { describe, expect, it } from "vitest";
import {
  CapabilityError,
  CapabilityNotFoundError,
  CapabilityRegistry,
  CapabilityUnavailableError,
  selectProvider,
  type Capability,
} from "../capabilities";
import { fakeCapability, makeRun } from "./helpers";

const availabilityContext = { workspaceId: "ws-1", run: makeRun() };

function executionContext(capabilityId: string) {
  const run = makeRun();
  return {
    run,
    stage: {
      id: "stage-1",
      runId: run.id,
      key: "brief",
      type: "creative_brief" as const,
      title: "Brief",
      capability: capabilityId,
      dependsOn: [],
      required: true,
      condition: null,
      maxAttempts: 2,
      status: "running" as const,
      attempt: 1,
      input: {},
      output: null,
      error: null,
      errorRetryable: null,
      provider: null,
      model: null,
      usage: [],
      costUsd: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    },
    workspaceId: "ws-1",
    projectId: "proj-1",
    input: {},
    previousOutput: null,
    stageOutputs: {},
    log: async () => {},
  };
}

describe("CapabilityRegistry", () => {
  it("registers capabilities and rejects duplicates or invalid ids", () => {
    const registry = new CapabilityRegistry();
    registry.register(
      fakeCapability("image.generate", "image", { providers: ["openai", "gemini"] }),
    );
    expect(registry.has("image.generate")).toBe(true);
    expect(registry.list().map((c) => c.id)).toEqual(["image.generate"]);
    expect(() => registry.register(fakeCapability("image.generate", "image"))).toThrow(
      /already registered/,
    );
    expect(() => registry.register(fakeCapability("Bad ID", "image"))).toThrow(
      /Invalid capability id/,
    );
  });

  it("discovers capabilities with live availability and providers", async () => {
    const registry = new CapabilityRegistry();
    registry.register(
      fakeCapability("image.generate", "image", { providers: ["openai", "gemini"] }),
    );
    registry.register(
      fakeCapability("video.generate", "video", { available: false, providers: [] }),
    );
    registry.register(
      fakeCapability("audio.narration", "audio", {
        available: () => false,
        providers: ["elevenlabs"],
      }),
    );

    const discovered = await registry.discover(availabilityContext);
    expect(discovered.map((c) => c.id)).toEqual([
      "image.generate",
      "video.generate",
      "audio.narration",
    ]);
    expect(discovered[0]?.availability).toEqual({
      available: true,
      reason: undefined,
      providers: ["openai", "gemini"],
    });
    expect(discovered[1]?.availability.available).toBe(false);
    expect(discovered[1]?.availability.reason).toContain("video.generate is unavailable");
    expect(discovered[2]?.availability).toMatchObject({
      available: false,
      providers: ["elevenlabs"],
    });
  });

  it("reports availability failures instead of throwing", async () => {
    const broken: Capability = {
      descriptor: {
        id: "broken.check",
        name: "Broken",
        description: "x",
        kind: "analysis",
        providers: [],
      },
      async availability() {
        throw new Error("credentials unavailable");
      },
      async execute() {
        return { status: "succeeded", output: {} };
      },
    };
    const registry = new CapabilityRegistry();
    registry.register(broken);
    expect(await registry.availability("broken.check", availabilityContext)).toEqual({
      available: false,
      reason: "credentials unavailable",
      providers: [],
    });
    expect(await registry.availability("missing.one", availabilityContext)).toEqual({
      available: false,
      reason: 'Capability "missing.one" is not registered.',
      providers: [],
    });
  });

  it("invokes a capability and returns its result", async () => {
    const registry = new CapabilityRegistry();
    registry.register(
      fakeCapability("text.generate", "text", {
        execute: async (context) => ({ status: "succeeded", output: { echo: context.input } }),
      }),
    );
    const result = await registry.invoke("text.generate", executionContext("text.generate"));
    expect(result.status).toBe("succeeded");
  });

  it("throws typed, non-retryable errors for unknown or unavailable capabilities", async () => {
    const registry = new CapabilityRegistry();
    registry.register(fakeCapability("video.generate", "video", { available: false }));

    await expect(registry.invoke("nope", executionContext("nope"))).rejects.toBeInstanceOf(
      CapabilityNotFoundError,
    );
    await expect(registry.invoke("nope", executionContext("nope"))).rejects.toMatchObject({
      retryable: false,
    });

    const unavailable = registry.invoke("video.generate", executionContext("video.generate"));
    await expect(unavailable).rejects.toBeInstanceOf(CapabilityUnavailableError);
    await expect(unavailable).rejects.toMatchObject({ retryable: false });
  });

  it("wraps unexpected failures as retryable capability errors and preserves typed errors", async () => {
    const registry = new CapabilityRegistry();
    registry.register(
      fakeCapability("text.generate", "text", {
        execute: async () => {
          throw new Error("socket hang up");
        },
      }),
    );
    registry.register(
      fakeCapability("image.generate", "image", {
        execute: async () => {
          throw new CapabilityError("image rejected", false, "invalid");
        },
      }),
    );
    await expect(
      registry.invoke("text.generate", executionContext("text.generate")),
    ).rejects.toMatchObject({ message: "socket hang up", retryable: true });
    await expect(
      registry.invoke("image.generate", executionContext("image.generate")),
    ).rejects.toMatchObject({ message: "image rejected", retryable: false });
  });

  it("selects a preferred provider or falls back to the first", () => {
    expect(selectProvider(["openai", "gemini"], "gemini")).toBe("gemini");
    expect(selectProvider(["openai", "gemini"], "anthropic")).toBe("openai");
    expect(selectProvider([], "openai")).toBeNull();
  });
});
