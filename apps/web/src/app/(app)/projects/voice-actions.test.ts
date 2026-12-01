import { beforeEach, describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({
  role: "member" as "viewer" | "member" | "admin" | "owner",
}));
const service = vi.hoisted(() => ({
  createSegment: vi.fn(async () => "22222222-2222-4222-8222-222222222222"),
  generateSegment: vi.fn(async () => ({
    status: "succeeded",
    generationId: "g",
    durationMs: 2400,
    warnings: [],
  })),
  placeSegmentOnTimeline: vi.fn(async () => {}),
  listVoices: vi.fn(async () => [{ id: "mock-aria", name: "Aria" }]),
  previewVoice: vi.fn(async () => null),
  selectTake: vi.fn(async () => {}),
  deleteSegment: vi.fn(async () => {}),
}));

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
vi.mock("@/lib/voice/service", () => service);

import {
  createSegmentAction,
  generateSegmentAction,
  listVoicesAction,
  placeSegmentAction,
} from "./voice-actions";

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
};

const valid = {
  projectId: "33333333-3333-4333-8333-333333333333",
  compositionId: "44444444-4444-4444-8444-444444444444",
  sceneId: "intro",
  role: "voiceover",
  speaker: "Narrator",
  connectionId: "mock",
  voiceId: "mock-aria",
  script: "Hello world.",
  speed: "1.1",
  emotion: "calm",
  generateNow: "on",
};

describe("voice actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewer.role = "member";
  });

  it("creates and generates a segment in the server-side workspace", async () => {
    const state = await createSegmentAction({}, form(valid));
    expect(state).toMatchObject({
      ok: true,
      message: expect.stringMatching(/generated \(2\.4s\)/),
    });
    expect(service.createSegment).toHaveBeenCalledWith(
      {},
      "11111111-1111-4111-8111-111111111111",
      expect.objectContaining({
        speaker: "Narrator",
        connectionId: "mock",
        settings: { speed: 1.1, emotion: "calm" },
      }),
    );
  });

  it("validates scripts and settings", async () => {
    expect((await createSegmentAction({}, form({ ...valid, script: "" }))).error).toMatch(
      /Write the line/,
    );
    expect((await createSegmentAction({}, form({ ...valid, speed: "9" }))).error).toMatch(
      /out of range/,
    );
    expect(
      (await createSegmentAction({}, form({ ...valid, connectionId: "javascript:alert(1)" }))).ok,
    ).toBe(false);
    expect(service.createSegment).not.toHaveBeenCalled();
  });

  it("blocks viewers from generating, placing or listing voices", async () => {
    viewer.role = "viewer";
    expect((await generateSegmentAction({}, form({ segmentId: "x" }))).error).toMatch(/Viewers/);
    expect((await placeSegmentAction({}, form({ segmentId: "x", compositionId: "y" }))).ok).toBe(
      false,
    );
    expect((await listVoicesAction("mock")).error).toBeTruthy();
    expect(service.generateSegment).not.toHaveBeenCalled();
    expect(service.listVoices).not.toHaveBeenCalled();
  });

  it("reports provider failures to the user", async () => {
    service.generateSegment.mockResolvedValueOnce({
      status: "failed",
      generationId: "g",
      code: "quota_exceeded",
      error: "Quota used up.",
    } as never);
    expect(await generateSegmentAction({}, form({ segmentId: "x" }))).toMatchObject({
      ok: false,
      error: "Quota used up.",
    });
  });

  it("rejects malformed connection ids before touching the service", async () => {
    expect(await listVoicesAction("../../etc")).toEqual({ error: "Unknown connection." });
    expect((await listVoicesAction("mock")).voices).toHaveLength(1);
  });
});
