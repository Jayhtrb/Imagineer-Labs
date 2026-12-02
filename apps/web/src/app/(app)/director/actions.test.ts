import { beforeEach, describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ role: "member" as "viewer" | "member" | "admin" | "owner" }));
const service = vi.hoisted(() => ({
  createSession: vi.fn(async () => "22222222-2222-4222-8222-222222222222"),
  runOperation: vi.fn(async () => ({
    version: { id: "v", number: 4 },
    summary: "Regenerated scene s2",
    model: {
      llm: "Backup · m",
      attempts: [
        { llm: "Primary · m", ok: false },
        { llm: "Backup · m", ok: true },
      ],
    },
  })),
  approveAndBuild: vi.fn(async () => ({
    compositionId: "c",
    projectId: "p",
    narration: { planned: 3, generated: 2, skipped: ["s5"], failed: [] },
  })),
  saveDirectorSettings: vi.fn(async () => {}),
}));
const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${url}` });
  }),
);

vi.mock("@/lib/tenant", () => ({
  getViewerContext: async () => ({
    configured: true,
    workspaces: [],
    user: { id: "u", email: "a@b.c", name: "A" },
    activeWorkspace: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "W",
      slug: "w",
      role: viewer.role,
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/director/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/director/service")>()),
  ...service,
}));
vi.mock("@/lib/usage/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/usage/service")>()),
  assertWithinPlan: vi.fn(async () => {}),
}));

import {
  approveAction,
  createSessionAction,
  directorOperationAction,
  saveDirectorSettingsAction,
} from "./actions";

const SESSION = "33333333-3333-4333-8333-333333333333";
const VERSION = "44444444-4444-4444-8444-444444444444";
const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) for (const item of [v].flat()) data.append(k, item);
  return data;
};

describe("director actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewer.role = "member";
  });

  it("creates a session from a validated brief", async () => {
    await expect(
      createSessionAction(
        {},
        form({
          idea: "A short video about weekly demos.",
          platform: "tiktok",
          durationSeconds: "30",
        }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(service.createSession).toHaveBeenCalledWith(
      {},
      "11111111-1111-4111-8111-111111111111",
      expect.objectContaining({
        brief: expect.objectContaining({ platform: "tiktok", durationSeconds: 30 }),
      }),
    );
    expect(
      (await createSessionAction({}, form({ idea: "short", durationSeconds: "30" }))).error,
    ).toMatch(/at least 10/);
    expect(
      (await createSessionAction({}, form({ idea: "A valid idea here.", durationSeconds: "9999" })))
        .ok,
    ).toBe(false);
  });

  it("parses Creative Mode scene edits into a validated scene", async () => {
    const state = await directorOperationAction(
      {},
      form({
        sessionId: SESSION,
        versionId: VERSION,
        op: "update_scene",
        sceneId: "s2",
        title: "Problem",
        purpose: "problem",
        durationSeconds: "6",
        layout: "bullets",
        headline: "What slows teams down",
        items: "Too many meetings\n\nNo demos\n",
        background: "radial",
        entrance: "slide",
        emphasis: "none",
        transition: "wipe",
        narrationText: "Most teams lose a day a week to status meetings.",
        speaker: "Expert",
        emotion: "serious",
        pace: "0.95",
      }),
    );
    expect(state.ok).toBe(true);
    expect(service.runOperation).toHaveBeenCalledWith({}, SESSION, VERSION, {
      type: "update_scene",
      scene: expect.objectContaining({
        id: "s2",
        durationSeconds: 6,
        visual: expect.objectContaining({
          layout: "bullets",
          items: ["Too many meetings", "No demos"],
        }),
        transition: { type: "wipe", direction: "left", durationSeconds: 0.5 },
        narration: {
          speaker: "Expert",
          text: "Most teams lose a day a week to status meetings.",
          emotion: "serious",
          pace: 0.95,
        },
      }),
    });
  });

  it("reports which model answered after a fallback", async () => {
    const state = await directorOperationAction(
      {},
      form({
        sessionId: SESSION,
        versionId: VERSION,
        op: "regenerate_scene",
        sceneId: "s2",
        instruction: "shorter",
      }),
    );
    expect(state.message).toBe(
      "Regenerated scene s2 — version 4 · Backup · m (after Primary · m failed).",
    );
  });

  it("rejects unknown operations, bad ids and viewers", async () => {
    expect(
      (
        await directorOperationAction(
          {},
          form({ sessionId: SESSION, versionId: VERSION, op: "drop_tables" }),
        )
      ).error,
    ).toBe("Unknown action.");
    expect(
      (
        await directorOperationAction(
          {},
          form({ sessionId: "x", versionId: VERSION, op: "fit_duration" }),
        )
      ).error,
    ).toBe("Unknown session.");
    expect(
      (
        await directorOperationAction(
          {},
          form({ sessionId: SESSION, versionId: VERSION, op: "generate_variations" }),
        )
      ).error,
    ).toMatch(/at least one platform/);
    viewer.role = "viewer";
    expect(
      (
        await directorOperationAction(
          {},
          form({ sessionId: SESSION, versionId: VERSION, op: "fit_duration" }),
        )
      ).error,
    ).toMatch(/Viewers/);
    expect(service.runOperation).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation to approve, and never renders", async () => {
    expect(
      (await approveAction({}, form({ sessionId: SESSION, versionId: VERSION }))).error,
    ).toMatch(/Confirm/);
    expect(service.approveAndBuild).not.toHaveBeenCalled();
    await expect(
      approveAction(
        {},
        form({ sessionId: SESSION, versionId: VERSION, confirm: "on", generateNarration: "on" }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(service.approveAndBuild).toHaveBeenCalledWith({}, SESSION, VERSION, {
      generateNarration: true,
    });
    expect(redirect).toHaveBeenCalledWith(
      "/projects/p/compositions/c?from=director&narrated=2&skipped=1&failed=0",
    );
  });

  it("lets only admins change the model chain", async () => {
    expect(
      (
        await saveDirectorSettingsAction(
          {},
          form({ connectionId: ["mock"], model: ["mock-director-1"] }),
        )
      ).error,
    ).toMatch(/Only admins/);
    viewer.role = "admin";
    const state = await saveDirectorSettingsAction(
      {},
      form({
        connectionId: ["mock", "", "bad id"],
        model: ["mock-director-1", "", "x"],
        temperature: "0.8",
      }),
    );
    expect(state.ok).toBe(false);
    const ok = await saveDirectorSettingsAction(
      {},
      form({ connectionId: ["mock", ""], model: ["mock-director-1", ""], temperature: "0.8" }),
    );
    expect(ok.ok).toBe(true);
    expect(service.saveDirectorSettings).toHaveBeenCalledWith(
      {},
      "11111111-1111-4111-8111-111111111111",
      { modelChain: [{ connectionId: "mock", model: "mock-director-1" }], temperature: 0.8 },
    );
  });
});
