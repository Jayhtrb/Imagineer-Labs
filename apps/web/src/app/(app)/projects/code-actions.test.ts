import { MockCodeAssistantLLM } from "@imagineer/code-mode";
import type { DirectorLLM } from "@imagineer/director";
import { assertComposition, createDemoComposition } from "@imagineer/video-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const WS = "11111111-1111-4111-8111-111111111111";
const COMP = "33333333-3333-4333-8333-333333333333";
const CP = "44444444-4444-4444-8444-444444444444";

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

const video = vi.hoisted(() => ({
  getComposition: vi.fn(),
  updateCompositionSpec: vi.fn(),
  listCheckpoints: vi.fn(async () => []),
  getCheckpointSpec: vi.fn(),
  restoreCheckpoint: vi.fn(async () => 9),
}));
const chain = vi.hoisted(() => ({ llms: null as DirectorLLM[] | null }));

vi.mock("@/lib/tenant", () => ({
  getViewerContext: async () => ({ configured: true, workspaces: [], ...viewer.current }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/video/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video/service")>()),
  ...video,
}));
vi.mock("@/lib/director/service", () => ({
  // The real chain is covered by the Director's tests; here we check the code
  // assistant asks for its own offline model and handles every outcome.
  buildModelChain: vi.fn(
    async (_db: unknown, _ws: string, _deps: unknown, options: { mock?: () => DirectorLLM }) =>
      chain.llms ?? (options.mock ? [options.mock()] : []),
  ),
}));

import { VideoError } from "@/lib/video/service";
import {
  checkpointSpecAction,
  proposeCodeChangeAction,
  restoreCheckpointAction,
  saveCodeAction,
} from "./code-actions";

const demo = () => assertComposition(createDemoComposition());
const record = (revision = 7) => ({
  id: COMP,
  workspaceId: WS,
  revision,
  lastChangeSource: "creative",
  lastChangeSummary: "Updated settings",
  composition: demo(),
  rawSpec: demo(),
});

beforeEach(() => {
  vi.clearAllMocks();
  viewer.current.user = { id: "u1", email: "a@b.c", name: "A" };
  viewer.current.activeWorkspace!.role = "member";
  chain.llms = null;
  video.getComposition.mockResolvedValue(record());
});

describe("AI code assistant action", () => {
  it("returns a reviewable proposal from the offline assistant without saving anything", async () => {
    const result = await proposeCodeChangeAction({
      compositionId: COMP,
      draftJson: JSON.stringify(demo()),
      scopeKey: "scene:intro",
      instruction: "make the title bounce in",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal).toMatchObject({
      scopeKey: "scene:intro",
      operations: 1,
      llm: new MockCodeAssistantLLM().label,
      warnings: [],
    });
    expect(result.proposal.afterText).toContain('"easeOutBack"');
    expect(JSON.parse(result.proposal.compositionJson).scenes[0].layers[6].enter.type).toBe("pop");
    expect(video.updateCompositionSpec).not.toHaveBeenCalled();
  });

  it("treats the draft as untrusted input", async () => {
    const polluted = await proposeCodeChangeAction({
      compositionId: COMP,
      draftJson: '{"__proto__": {"admin": true}}',
      scopeKey: "composition",
      instruction: "x",
    });
    expect(polluted).toMatchObject({ ok: false, error: expect.stringMatching(/__proto__/) });
    const invalid = await proposeCodeChangeAction({
      compositionId: COMP,
      draftJson: JSON.stringify({ ...demo(), fps: 999 }),
      scopeKey: "composition",
      instruction: "x",
    });
    expect(invalid).toMatchObject({ ok: false, error: expect.stringMatching(/Fix the errors/) });
  });

  it("refuses compositions outside the active workspace", async () => {
    video.getComposition.mockResolvedValue({
      ...record(),
      workspaceId: "99999999-9999-4999-8999-999999999999",
    });
    const result = await proposeCodeChangeAction({
      compositionId: COMP,
      draftJson: JSON.stringify(demo()),
      scopeKey: "composition",
      instruction: "fade in",
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/no longer exists/) });
  });

  it("explains when no model produced a valid change", async () => {
    chain.llms = [
      {
        id: "bad",
        label: "Bad model",
        complete: async () => ({ text: "not json", model: "m", inputTokens: 1, outputTokens: 1 }),
      },
    ];
    const result = await proposeCodeChangeAction({
      compositionId: COMP,
      draftJson: JSON.stringify(demo()),
      scopeKey: "composition",
      instruction: "fade in",
    });
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/None of the AI models/),
    });
    if (!result.ok) expect(result.details?.[0]).toMatch(/Bad model/);

    chain.llms = [];
    const none = await proposeCodeChangeAction({
      compositionId: COMP,
      draftJson: JSON.stringify(demo()),
      scopeKey: "composition",
      instruction: "fade in",
    });
    expect(none).toMatchObject({ ok: false, error: expect.stringMatching(/No AI model/) });
  });

  it("is for members only", async () => {
    viewer.current.activeWorkspace!.role = "viewer";
    const result = await proposeCodeChangeAction({
      compositionId: COMP,
      draftJson: "{}",
      scopeKey: "composition",
      instruction: "x",
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/Viewers/) });
  });
});

describe("saving code", () => {
  it("saves with the edited revision and the change's source", async () => {
    video.updateCompositionSpec.mockResolvedValue({ revision: 8 });
    const result = await saveCodeAction({
      compositionId: COMP,
      spec: "{}",
      expectedRevision: 7,
      source: "ai_assistant",
      summary: "make the title bounce in",
    });
    expect(result).toEqual({ ok: true, revision: 8 });
    expect(video.updateCompositionSpec).toHaveBeenCalledWith({}, COMP, "{}", {
      expectedRevision: 7,
      source: "ai_assistant",
      summary: "make the title bounce in",
    });
  });

  it("returns the latest revision on a conflict so the client can merge", async () => {
    video.updateCompositionSpec.mockRejectedValue(new VideoError("newer version", "conflict"));
    video.getComposition.mockResolvedValue(record(9));
    const result = await saveCodeAction({
      compositionId: COMP,
      spec: "{}",
      expectedRevision: 7,
      source: "code",
    });
    expect(result).toMatchObject({
      ok: false,
      conflict: true,
      latest: { revision: 9, lastChangeSource: "creative" },
    });
    if (!result.ok) expect(JSON.parse(result.latest!.specText).scenes).toHaveLength(5);
  });

  it("rejects malformed input and viewers before touching the database", async () => {
    expect(
      (
        await saveCodeAction({
          compositionId: "nope",
          spec: "{}",
          expectedRevision: 1,
          source: "code",
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await saveCodeAction({
          compositionId: COMP,
          spec: "{}",
          expectedRevision: 1,
          source: "admin" as "code",
        })
      ).ok,
    ).toBe(false);
    viewer.current.activeWorkspace!.role = "viewer";
    expect(
      (
        await saveCodeAction({
          compositionId: COMP,
          spec: "{}",
          expectedRevision: 1,
          source: "code",
        })
      ).ok,
    ).toBe(false);
    expect(video.updateCompositionSpec).not.toHaveBeenCalled();
  });
});

describe("history", () => {
  it("restores only checkpoints of the same composition, with the expected revision", async () => {
    video.getCheckpointSpec.mockResolvedValue({ compositionId: COMP, revision: 5, spec: demo() });
    expect(
      await restoreCheckpointAction({ compositionId: COMP, checkpointId: CP, expectedRevision: 8 }),
    ).toEqual({ ok: true, revision: 9 });
    expect(video.restoreCheckpoint).toHaveBeenCalledWith({}, CP, 8);

    video.getCheckpointSpec.mockResolvedValue({
      compositionId: "55555555-5555-4555-8555-555555555555",
      revision: 5,
      spec: {},
    });
    const other = await restoreCheckpointAction({
      compositionId: COMP,
      checkpointId: CP,
      expectedRevision: 8,
    });
    expect(other).toMatchObject({ ok: false, error: expect.stringMatching(/isn't part/) });
    expect(video.restoreCheckpoint).toHaveBeenCalledTimes(1);
  });

  it("lets viewers compare but not restore", async () => {
    viewer.current.activeWorkspace!.role = "viewer";
    video.getCheckpointSpec.mockResolvedValue({ compositionId: COMP, revision: 5, spec: { a: 1 } });
    expect(await checkpointSpecAction(CP)).toMatchObject({ ok: true, revision: 5 });
    expect(
      (
        await restoreCheckpointAction({
          compositionId: COMP,
          checkpointId: CP,
          expectedRevision: 8,
        })
      ).ok,
    ).toBe(false);
  });
});
