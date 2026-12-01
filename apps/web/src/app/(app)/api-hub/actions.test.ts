import { beforeEach, describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({
  current: {
    configured: true,
    user: { id: "u1", email: "a@b.c", name: "A" } as {
      id: string;
      email: string;
      name: string;
    } | null,
    workspaces: [],
    activeWorkspace: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "WS",
      slug: "ws",
      role: "admin",
    } as {
      id: string;
      name: string;
      slug: string;
      role: "viewer" | "member" | "admin" | "owner";
    } | null,
  },
}));

const service = vi.hoisted(() => ({
  createConnection: vi.fn(async () => "22222222-2222-4222-8222-222222222222"),
  testConnection: vi.fn(async () => ({
    status: "healthy",
    message: "Connected — 3 models available.",
    latencyMs: 5,
    modelsCount: 3,
  })),
  replaceConnectionKey: vi.fn(async () => {}),
  removeConnection: vi.fn(async () => {}),
  updateSettings: vi.fn(async () => {}),
}));

vi.mock("@/lib/tenant", () => ({ getViewerContext: async () => viewer.current }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/api-hub/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-hub/service")>()),
  ...service,
}));

import {
  createConnectionAction,
  removeConnectionAction,
  testConnectionAction,
  updateBudgetAction,
} from "./actions";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}

const SECRET = "sk-THIS-IS-SECRET-1234567890";

describe("API Hub actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewer.current.user = { id: "u1", email: "a@b.c", name: "A" };
    viewer.current.activeWorkspace = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "WS",
      slug: "ws",
      role: "admin",
    };
  });

  it("creates a connection in the active workspace, ignoring client-supplied workspace ids", async () => {
    const state = await createConnectionAction(
      {},
      form({
        workspaceId: "99999999-9999-4999-8999-999999999999",
        provider: "openai",
        label: "Prod",
        apiKey: SECRET,
        testAfterSave: "on",
      }),
    );
    expect(state.ok).toBe(true);
    expect(service.createConnection).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        workspaceId: "11111111-1111-4111-8111-111111111111",
        provider: "openai",
      }),
    );
    expect(service.testConnection).toHaveBeenCalled();
    expect(JSON.stringify(state)).not.toContain(SECRET);
  });

  it("rejects members trying to add keys", async () => {
    viewer.current.activeWorkspace!.role = "member";
    const state = await createConnectionAction(
      {},
      form({ provider: "openai", label: "x", apiKey: SECRET }),
    );
    expect(state).toMatchObject({ ok: false, error: expect.stringMatching(/admins/) });
    expect(service.createConnection).not.toHaveBeenCalled();
  });

  it("validates input before touching the service", async () => {
    const state = await createConnectionAction(
      {},
      form({ provider: "skynet", label: "x", apiKey: SECRET }),
    );
    expect(state.ok).toBe(false);
    expect(service.createConnection).not.toHaveBeenCalled();

    const custom = await createConnectionAction(
      {},
      form({ provider: "openai_compatible", label: "x", apiKey: SECRET }),
    );
    expect(custom.error).toMatch(/base URL/);
  });

  it("lets members test but not remove connections", async () => {
    viewer.current.activeWorkspace!.role = "member";
    const id = "22222222-2222-4222-8222-222222222222";
    expect((await testConnectionAction({}, form({ credentialId: id }))).ok).toBe(true);
    expect((await removeConnectionAction({}, form({ credentialId: id }))).ok).toBe(false);
    expect(service.removeConnection).not.toHaveBeenCalled();
  });

  it("blocks viewers from testing and signed-out users entirely", async () => {
    viewer.current.activeWorkspace!.role = "viewer";
    expect(
      (
        await testConnectionAction(
          {},
          form({ credentialId: "22222222-2222-4222-8222-222222222222" }),
        )
      ).ok,
    ).toBe(false);
    viewer.current.user = null;
    expect((await updateBudgetAction({}, form({ monthlyBudgetUsd: "10" }))).ok).toBe(false);
    expect(service.testConnection).not.toHaveBeenCalled();
    expect(service.updateSettings).not.toHaveBeenCalled();
  });

  it("parses budgets, allowing an empty value to clear the limit", async () => {
    await updateBudgetAction({}, form({ monthlyBudgetUsd: "", alertThresholdPct: "70" }));
    expect(service.updateSettings).toHaveBeenLastCalledWith(
      {},
      "11111111-1111-4111-8111-111111111111",
      {
        monthlyBudgetUsd: null,
        alertThresholdPct: 70,
      },
    );
    const bad = await updateBudgetAction({}, form({ monthlyBudgetUsd: "-5" }));
    expect(bad.ok).toBe(false);
  });

  it("hides unexpected internal errors", async () => {
    service.removeConnection.mockRejectedValueOnce(
      new Error("connection string postgres://secret"),
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const state = await removeConnectionAction(
      {},
      form({ credentialId: "22222222-2222-4222-8222-222222222222" }),
    );
    expect(state.error).toBe("Something went wrong. Please try again.");
    expect(JSON.stringify(spy.mock.calls)).not.toContain("postgres://secret");
    spy.mockRestore();
  });
});
