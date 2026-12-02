import { beforeEach, describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({
  current: {
    user: { id: "u1", email: "a@b.c", name: "A" } as {
      id: string;
      email: string;
      name: string;
    } | null,
    activeWorkspace: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "WS",
      slug: "ws",
      role: "member",
    } as {
      id: string;
      name: string;
      slug: string;
      role: "viewer" | "member" | "admin" | "owner";
    } | null,
  },
}));

const service = vi.hoisted(() => ({
  createProject: vi.fn(async () => "22222222-2222-4222-8222-222222222222"),
  createComposition: vi.fn(async () => "33333333-3333-4333-8333-333333333333"),
  updateCompositionSettings: vi.fn(async () => ({})),
  updateCompositionSpec: vi.fn(async () => ({ revision: 8 })),
  deleteComposition: vi.fn(async () => {}),
  requestRender: vi.fn(async () => "job"),
  cancelRender: vi.fn(async () => true),
}));

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${url}` });
  }),
);

vi.mock("@/lib/tenant", () => ({
  getViewerContext: async () => ({ configured: true, workspaces: [], ...viewer.current }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/video/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video/service")>()),
  ...service,
}));
vi.mock("@/lib/usage/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/usage/service")>()),
  assertWithinPlan: vi.fn(async () => {}),
}));

import {
  createCompositionAction,
  createProjectAction,
  requestRenderAction,
  saveSettingsAction,
  saveSpecAction,
} from "./actions";
import { VideoError } from "@/lib/video/service";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}

describe("video actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewer.current.user = { id: "u1", email: "a@b.c", name: "A" };
    viewer.current.activeWorkspace!.role = "member";
  });

  it("creates a project in the server-side workspace and redirects to it", async () => {
    await expect(
      createProjectAction(
        {},
        form({ name: "Launch", workspaceId: "99999999-9999-4999-8999-999999999999" }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(service.createProject).toHaveBeenCalledWith(
      {},
      { workspaceId: "11111111-1111-4111-8111-111111111111", name: "Launch" },
    );
    expect(redirect).toHaveBeenCalledWith("/projects/22222222-2222-4222-8222-222222222222");
  });

  it("validates new compositions", async () => {
    const bad = await createCompositionAction(
      {},
      form({
        projectId: "22222222-2222-4222-8222-222222222222",
        name: "x",
        template: "hologram",
        width: "1280",
        height: "720",
        fps: "30",
      }),
    );
    expect(bad.ok).toBe(false);
    expect(service.createComposition).not.toHaveBeenCalled();

    await expect(
      createCompositionAction(
        {},
        form({
          projectId: "22222222-2222-4222-8222-222222222222",
          name: "Demo",
          template: "demo",
          width: "1280",
          height: "720",
          fps: "30",
        }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith(
      "/projects/22222222-2222-4222-8222-222222222222/compositions/33333333-3333-4333-8333-333333333333",
    );
  });

  it("collects scene durations from the settings form", async () => {
    const state = await saveSettingsAction(
      {},
      form({
        compositionId: "33333333-3333-4333-8333-333333333333",
        name: "Demo",
        width: "1920",
        height: "1080",
        fps: "60",
        "scene:intro": "4.5",
        "scene:outro": "2",
      }),
    );
    expect(state.ok).toBe(true);
    expect(service.updateCompositionSettings).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ fps: 60, sceneSeconds: { intro: 4.5, outro: 2 } }),
    );
  });

  it("returns validation details from the code editor", async () => {
    service.updateCompositionSpec.mockRejectedValueOnce(
      new VideoError("The composition has errors.", "invalid", [
        { path: "fps", message: "Too big" },
      ]),
    );
    const state = await saveSpecAction(
      {},
      form({
        compositionId: "33333333-3333-4333-8333-333333333333",
        spec: "{}",
        expectedRevision: "3",
      }),
    );
    expect(state).toMatchObject({ ok: false, details: [{ path: "fps", message: "Too big" }] });
  });

  it("requires the edited revision and reports conflicts", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    expect((await saveSpecAction({}, form({ compositionId: id, spec: "{}" }))).ok).toBe(false);
    expect(service.updateCompositionSpec).not.toHaveBeenCalled();

    const ok = await saveSpecAction(
      {},
      form({
        compositionId: id,
        spec: "{}",
        expectedRevision: "7",
        source: "ai_assistant",
        summary: "Bounce",
      }),
    );
    expect(ok).toMatchObject({ ok: true, revision: 8 });
    expect(service.updateCompositionSpec).toHaveBeenCalledWith({}, id, "{}", {
      expectedRevision: 7,
      source: "ai_assistant",
      summary: "Bounce",
    });

    service.updateCompositionSpec.mockRejectedValueOnce(
      new VideoError("Someone saved a newer version.", "conflict"),
    );
    const stale = await saveSpecAction(
      {},
      form({ compositionId: id, spec: "{}", expectedRevision: "6" }),
    );
    expect(stale).toMatchObject({ ok: false, conflict: true });
  });

  it("blocks viewers and signed-out users", async () => {
    viewer.current.activeWorkspace!.role = "viewer";
    expect((await requestRenderAction({}, form({ compositionId: "x" }))).error).toMatch(/Viewers/);
    viewer.current.user = null;
    expect((await saveSpecAction({}, form({ compositionId: "x", spec: "{}" }))).ok).toBe(false);
    expect(service.requestRender).not.toHaveBeenCalled();
    expect(service.updateCompositionSpec).not.toHaveBeenCalled();
  });

  it("queues renders for members", async () => {
    const state = await requestRenderAction(
      {},
      form({ compositionId: "33333333-3333-4333-8333-333333333333" }),
    );
    expect(state).toMatchObject({ ok: true, message: expect.stringMatching(/queued/) });
  });
});
