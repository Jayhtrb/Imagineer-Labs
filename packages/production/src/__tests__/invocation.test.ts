import { describe, expect, it } from "vitest";
import { CapabilityError, type CapabilityContext } from "../capabilities";
import { CapabilityInvocationAdapter } from "../invocation";
import type { ProductionPlan } from "../schema";
import { makeRegistry, makeRun, makeStage, fakeCapability } from "./helpers";

function context(overrides: Partial<CapabilityContext> = {}): CapabilityContext {
  const run = makeRun({
    plan: { capabilities: ["brief.compile"] } as unknown as ProductionPlan,
  });
  const stage = makeStage("run-1", "brief", "creative_brief", "brief.compile");
  return {
    run,
    stage,
    workspaceId: "ws-1",
    projectId: "proj-1",
    input: {},
    previousOutput: null,
    stageOutputs: {},
    log: async () => {},
    ...overrides,
  };
}

describe("CapabilityInvocationAdapter", () => {
  it("enforces capability approval from the run plan and workspace scope", async () => {
    let executed = 0;
    const registry = makeRegistry([
      fakeCapability("brief.compile", "text", {
        execute: async () => {
          executed += 1;
          return { status: "succeeded", output: { ok: true } };
        },
      }),
      fakeCapability("image.generate", "image"),
    ]);
    const audits: string[] = [];
    const adapter = new CapabilityInvocationAdapter(registry, {
      audit: (event) => {
        audits.push(`${event.id}:${event.outcome}`);
      },
    });

    const ok = await adapter.invoke("brief.compile", context());
    expect(ok.status).toBe("succeeded");
    expect(executed).toBe(1);

    await expect(adapter.invoke("image.generate", context())).rejects.toMatchObject({
      code: "capability_not_approved",
      retryable: false,
    });
    await expect(
      adapter.invoke("brief.compile", context({ workspaceId: "other-workspace" })),
    ).rejects.toMatchObject({ code: "capability_not_approved" });
    expect(executed).toBe(1);
    expect(audits).toEqual([
      "brief.compile:succeeded",
      "image.generate:denied",
      "brief.compile:denied",
    ]);
  });

  it("honors an explicit allowlist and custom approval hook", async () => {
    const registry = makeRegistry([fakeCapability("brief.compile", "text")]);
    const allowlist = new CapabilityInvocationAdapter(registry, {
      approvedCapabilityIds: ["brief.compile"],
    });
    const run = makeRun();
    const ctx = context({
      run,
      stage: makeStage("run-1", "brief", "creative_brief", "brief.compile"),
    });
    // No plan capabilities: the explicit allowlist still approves.
    await expect(allowlist.invoke("brief.compile", ctx)).resolves.toMatchObject({
      status: "succeeded",
    });
    const custom = new CapabilityInvocationAdapter(registry, {
      approveCapability: (id) => id === "brief.compile",
    });
    await expect(custom.invoke("brief.compile", ctx)).resolves.toMatchObject({
      status: "succeeded",
    });
  });

  it("aborts an invocation that exceeds the capability timeout and records it as retryable", async () => {
    const registry = makeRegistry([
      fakeCapability("image.generate", "image", {
        execute: () => new Promise(() => {}),
      }),
    ]);
    const audits: Array<{ outcome: string; reason?: string }> = [];
    const adapter = new CapabilityInvocationAdapter(registry, {
      approvedCapabilityIds: ["image.generate"],
      defaultTimeoutMs: 15,
      capabilityTimeoutsMs: { "image.generate": 15 },
      audit: (event) => {
        audits.push({ outcome: event.outcome, reason: event.reason });
      },
    });
    await expect(adapter.invoke("image.generate", context())).rejects.toMatchObject({
      code: "capability_timeout",
      retryable: true,
    });
    expect(audits.some((event) => event.outcome === "timeout")).toBe(true);
  });

  it("denies external integrations until approved, activated, permitted and wired", async () => {
    const registry = makeRegistry([]);
    const notApproved = new CapabilityInvocationAdapter(registry, {
      approveIntegration: () => ({
        approved: false,
        activated: false,
        reason: "Pending evaluation.",
      }),
      integrationExecutor: async () => ({ ok: true }),
    });
    await expect(
      notApproved.invokeIntegration({
        entryId: "integration:abc:search",
        kind: "mcp_http",
        workspaceId: "ws-1",
        toolName: "search",
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: "integration_not_approved" });

    const notActivated = new CapabilityInvocationAdapter(registry, {
      approveIntegration: () => ({ approved: true, activated: false }),
      integrationExecutor: async () => ({ ok: true }),
    });
    await expect(
      notActivated.invokeIntegration({
        entryId: "integration:abc:search",
        kind: "mcp_http",
        workspaceId: "ws-1",
        toolName: "search",
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: "integration_not_approved" });

    const noExecutor = new CapabilityInvocationAdapter(registry, {
      approveIntegration: () => ({ approved: true, activated: true }),
    });
    await expect(
      noExecutor.invokeIntegration({
        entryId: "integration:abc:search",
        kind: "mcp_http",
        workspaceId: "ws-1",
        toolName: "search",
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: "integration_executor_unavailable" });
  });

  it("resolves credentials only at the integration boundary and redacts them from errors/audit", async () => {
    const registry = makeRegistry([]);
    const secret = "sk-super-secret-value";
    const audits: string[] = [];
    let receivedConfig: Record<string, unknown> | null = null;
    const adapter = new CapabilityInvocationAdapter(registry, {
      resolveEnv: (name) => (name === "MCP_TOKEN" ? secret : undefined),
      approveIntegration: (invocation) => ({
        approved: true,
        activated: eventApproved(invocation.entryId),
      }),
      integrationExecutor: async (request) => {
        receivedConfig = request.config;
        expect(request.arguments).toEqual({ q: "hello" });
        return { text: "result" };
      },
      audit: (event) => {
        audits.push(JSON.stringify(event));
      },
    });
    const result = await adapter.invokeIntegration({
      entryId: "integration:abc:search",
      kind: "mcp_http",
      workspaceId: "ws-1",
      toolName: "search",
      arguments: { q: "hello" },
      // Extra runtime config (not part of the public invocation type) with placeholders.
      ...({
        config: {
          url: "https://mcp.example.test",
          headers: { Authorization: "Bearer ${ENV:MCP_TOKEN}" },
        },
      } as object),
    });
    expect(result).toEqual({ text: "result" });
    expect(receivedConfig).toEqual({
      url: "https://mcp.example.test",
      headers: { Authorization: `Bearer ${secret}` },
    });

    // Failure messages are redacted before reaching the caller or the audit log.
    const failing = new CapabilityInvocationAdapter(registry, {
      resolveEnv: () => secret,
      approveIntegration: () => ({ approved: true, activated: true }),
      integrationExecutor: async () => {
        throw new Error(`Provider rejected token ${secret}`);
      },
      audit: (event) => {
        audits.push(JSON.stringify(event));
      },
    });
    await expect(
      failing.invokeIntegration({
        entryId: "integration:abc:search",
        kind: "mcp_http",
        workspaceId: "ws-1",
        toolName: "search",
        arguments: {},
        ...({ config: { headers: { Authorization: "Bearer ${ENV:MCP_TOKEN}" } } } as object),
      }),
    ).rejects.toThrow(/redacted/);
    expect(audits.join(" ")).not.toContain(secret);
    expect(audits.join(" ")).not.toContain("Bearer");
  });

  it("fails closed when a required integration credential is missing", async () => {
    const registry = makeRegistry([]);
    let executorCalled = false;
    const adapter = new CapabilityInvocationAdapter(registry, {
      approveIntegration: () => ({ approved: true, activated: true }),
      resolveEnv: () => undefined,
      integrationExecutor: async () => {
        executorCalled = true;
        return {};
      },
    });
    await expect(
      adapter.invokeIntegration({
        entryId: "integration:abc:search",
        kind: "mcp_http",
        workspaceId: "ws-1",
        toolName: "search",
        arguments: {},
        ...({ config: { headers: { Authorization: "Bearer ${ENV:MISSING_TOKEN}" } } } as object),
      }),
    ).rejects.toMatchObject({ code: "integration_credential_missing" });
    expect(executorCalled).toBe(false);
  });
});

function eventApproved(entryId: string): boolean {
  return entryId === "integration:abc:search";
}

void CapabilityError;
