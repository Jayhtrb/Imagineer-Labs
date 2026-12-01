import {
  addConcepts,
  briefSchema,
  generateConcepts,
  generateStoryboard,
  MockDirectorLLM,
  newDocument,
  selectedConcept,
  setCastVoice,
  setStoryboard,
  type CreativeDocument,
} from "@imagineer/director";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret, generateEncryptionKey, parseKeyRing } from "@/lib/api-hub/crypto";

const voice = vi.hoisted(() => ({
  createSegment: vi.fn(async () => "seg-id"),
  generateSegment: vi.fn(async () => ({
    status: "succeeded",
    generationId: "g",
    durationMs: 2000,
    warnings: [],
  })),
  placeSegmentOnTimeline: vi.fn(async () => {}),
}));
const video = vi.hoisted(() => ({
  createCompositionFromSpec: vi.fn(async () => "comp-id"),
  createProject: vi.fn(async () => "project-id"),
}));
vi.mock("@/lib/voice/service", () => voice);
vi.mock("@/lib/video/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video/service")>()),
  ...video,
}));

import type { DB } from "@/lib/video/service";
import { approveAndBuild, buildModelChain, pickDefaultModel, runOperation } from "./service";

const WS = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const V1 = "33333333-3333-4333-8333-333333333333";
const CRED = "44444444-4444-4444-8444-444444444444";
const SECRET = "sk-openai-SECRET-0123456789abcdef";
const brief = briefSchema.parse({
  idea: "Show how weekly demos help small teams ship faster.",
  platform: "youtube",
  durationSeconds: 45,
  callToAction: "Try it",
});

interface Call {
  kind: string;
  name: string;
  payload?: unknown;
}

function fakeDb(state: {
  doc: CreativeDocument;
  settings?: unknown;
  connections?: unknown[];
  models?: unknown[];
  rpc?: Record<string, unknown>;
}) {
  const calls: Call[] = [];
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: "user" } } }) },
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ kind: "rpc", name, payload: args });
      if (name === "append_director_version")
        return { data: [{ id: "new-version", version_number: 2 }], error: null };
      return { data: state.rpc?.[name] ?? null, error: null };
    }),
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const data = (): unknown => {
        switch (table) {
          case "director_sessions":
            return {
              id: SESSION,
              workspace_id: WS,
              title: "T",
              status: "draft",
              project_id: "project-id",
              composition_id: null,
              updated_at: "2026-12-01T00:00:00Z",
              current_version_id: V1,
              approved_version_id: null,
              projects: { name: "P" },
            };
          case "director_versions":
            return filters.id
              ? { id: V1, version_number: 1, document: state.doc }
              : [
                  {
                    id: V1,
                    version_number: 1,
                    kind: "brief",
                    summary: "Brief",
                    generated_by: null,
                    created_at: "2026-12-01T00:00:00Z",
                  },
                ];
          case "director_settings":
            return state.settings ?? null;
          case "api_credentials":
            return state.connections ?? [];
          case "api_credential_models":
            return state.models ?? [];
          default:
            return null;
        }
      };
      const b: Record<string, unknown> = {};
      for (const m of ["select", "in", "order", "limit", "lte"]) b[m] = () => b;
      b.eq = (col: string, value: unknown) => ((filters[col] = value), b);
      b.insert = (payload: unknown) => (calls.push({ kind: "insert", name: table, payload }), b);
      b.maybeSingle = async () => ({ data: data(), error: null });
      b.single = async () => ({ data: data(), error: null });
      b.then = (resolve: (v: unknown) => unknown) => resolve({ data: data(), error: null });
      return b;
    },
  };
  return { db: db as unknown as DB, calls };
}

async function storyboardDoc(withVoices: boolean) {
  const llm = [new MockDirectorLLM()];
  let doc = addConcepts(newDocument(brief), (await generateConcepts(llm, brief)).concepts);
  const sel = selectedConcept(doc)!;
  const sb = await generateStoryboard(llm, brief, sel.concept, sel.hook);
  doc = setStoryboard(doc, sb.storyboard, sb.cast);
  if (withVoices)
    doc = setCastVoice(doc, "Narrator", {
      connectionId: "mock",
      voiceId: "mock-aria",
      voiceName: "Aria",
    });
  return doc;
}

beforeEach(() => vi.clearAllMocks());

describe("model selection", () => {
  it("prefers capable chat models and skips non-chat ones", () => {
    expect(pickDefaultModel(["text-embedding-3", "whisper-1", "gpt-4o-mini", "gpt-4o"])).toBe(
      "gpt-4o-mini",
    );
    expect(pickDefaultModel(["claude-opus-x", "claude-sonnet-y"])).toBe("claude-sonnet-y");
    expect(pickDefaultModel(["tts-1", "dall-e-3"])).toBeNull();
    expect(pickDefaultModel(["some-model"])).toBe("some-model");
  });

  it("auto-builds a chain from API Hub connections, skipping invalid keys, then the offline director", async () => {
    const { db } = fakeDb({
      doc: newDocument(brief),
      connections: [
        { id: CRED, label: "OpenAI", provider: "openai", status: "healthy" },
        { id: "bad", label: "Broken", provider: "groq", status: "invalid_key" },
      ],
      models: [
        { credential_id: CRED, model_id: "gpt-4o-mini" },
        { credential_id: "bad", model_id: "llama-3.1-8b" },
      ],
    });
    const chain = await buildModelChain(db, WS);
    expect(chain.map((l) => l.label)).toEqual(["OpenAI · gpt-4o-mini", "Offline director (mock)"]);
  });

  it("uses the configured chain in order", async () => {
    const { db } = fakeDb({
      doc: newDocument(brief),
      settings: {
        model_chain: [
          { connectionId: "mock", model: "mock-director-1" },
          { connectionId: CRED, model: "gpt-4.1" },
        ],
        temperature: 0.7,
      },
      connections: [{ id: CRED, label: "OpenAI", provider: "openai", status: "healthy" }],
    });
    expect((await buildModelChain(db, WS)).map((l) => l.label)).toEqual([
      "Offline director (mock)",
      "OpenAI · gpt-4.1",
    ]);
  });
});

describe("runOperation", () => {
  it("falls back from a failing provider to the next model, records usage, and appends a version", async () => {
    const keyRing = parseKeyRing(`k1:${generateEncryptionKey()}`)!;
    const enc = encryptSecret(SECRET, { workspaceId: WS, credentialId: CRED }, keyRing);
    const providerFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${SECRET}`);
      return new Response(JSON.stringify({ error: { message: `bad key ${SECRET}` } }), {
        status: 401,
      });
    });
    const { db, calls } = fakeDb({
      doc: newDocument(brief),
      settings: {
        model_chain: [
          { connectionId: CRED, model: "gpt-4o-mini" },
          { connectionId: "mock", model: "mock-director-1" },
        ],
        temperature: null,
      },
      connections: [{ id: CRED, label: "OpenAI", provider: "openai", status: "healthy" }],
      rpc: {
        get_api_credential_secret: [
          {
            credential_id: CRED,
            workspace_id: WS,
            provider: "openai",
            base_url: null,
            ciphertext: enc.ciphertext,
            iv: enc.iv,
            auth_tag: enc.authTag,
            key_id: enc.keyId,
          },
        ],
      },
    });

    const outcome = await runOperation(
      db,
      SESSION,
      V1,
      { type: "generate_concepts" },
      { keyRing, fetch: providerFetch as unknown as typeof fetch },
    );

    expect(outcome.model?.attempts.map((a) => [a.llm, a.ok])).toEqual([
      ["OpenAI · gpt-4o-mini", false],
      ["Offline director (mock)", true],
    ]);
    const usage = calls.find((c) => c.name === "api_usage_events")?.payload;
    expect(usage).toMatchObject({
      provider: "openai",
      model: "gpt-4o-mini",
      operation: "director.concepts",
      succeeded: false,
    });
    const append = calls.find((c) => c.name === "append_director_version")!.payload as Record<
      string,
      unknown
    >;
    expect(append).toMatchObject({
      p_session_id: SESSION,
      p_parent_version_id: V1,
      p_kind: "generate_concepts",
      p_generated_by: "Offline director (mock)",
    });
    expect((append.p_document as CreativeDocument).concepts).toHaveLength(3);
    expect(JSON.stringify(calls)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
  });

  it("refuses stale edits", async () => {
    const { db, calls } = fakeDb({ doc: newDocument(brief) });
    await expect(
      runOperation(db, SESSION, "55555555-5555-4555-8555-555555555555", { type: "fit_duration" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(calls.some((c) => c.name === "append_director_version")).toBe(false);
  });

  it("explains when no model is available", async () => {
    vi.stubEnv("DIRECTOR_MOCK_PROVIDER", "false");
    const { db } = fakeDb({ doc: newDocument(brief) });
    await expect(
      runOperation(db, SESSION, V1, { type: "generate_concepts" }),
    ).rejects.toMatchObject({ code: "models", message: expect.stringMatching(/No AI model/) });
    vi.unstubAllEnvs();
  });

  it("applies Creative Mode scene edits as a new version", async () => {
    const doc = await storyboardDoc(false);
    const { db, calls } = fakeDb({ doc });
    const scene = {
      ...doc.storyboard!.scenes[1]!,
      visual: { ...doc.storyboard!.scenes[1]!.visual, headline: "Edited headline" },
    };
    await runOperation(db, SESSION, V1, { type: "update_scene", scene });
    const saved = (
      calls.find((c) => c.name === "append_director_version")!.payload as {
        p_document: CreativeDocument;
      }
    ).p_document;
    expect(saved.storyboard!.scenes[1]!.visual.headline).toBe("Edited headline");
    expect(saved.storyboard!.scenes[0]).toEqual(doc.storyboard!.scenes[0]);
  });
});

describe("approveAndBuild", () => {
  it("builds a validated composition, creates narration through the Voice Engine and records approval — without rendering", async () => {
    const doc = await storyboardDoc(true);
    const { db, calls } = fakeDb({ doc });
    const outcome = await approveAndBuild(db, SESSION, V1, { generateNarration: true });

    expect(video.createCompositionFromSpec).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        workspaceId: WS,
        projectId: "project-id",
        spec: expect.objectContaining({ schemaVersion: 1, width: 1920, height: 1080 }),
      }),
    );
    const narrated = doc.storyboard!.scenes.filter(
      (s) => s.narration?.speaker === "Narrator",
    ).length;
    expect(voice.createSegment).toHaveBeenCalledTimes(narrated);
    expect(voice.createSegment).toHaveBeenCalledWith(
      db,
      WS,
      expect.objectContaining({
        compositionId: "comp-id",
        connectionId: "mock",
        voiceId: "mock-aria",
        settings: expect.objectContaining({
          emotion: expect.any(String),
          speed: expect.any(Number),
        }),
      }),
    );
    expect(voice.placeSegmentOnTimeline).toHaveBeenCalledTimes(narrated);
    expect(outcome.narration.generated).toBe(narrated);
    expect(outcome.narration.skipped.some((s) => /Expert/.test(s))).toBe(true);
    expect(calls.find((c) => c.name === "approve_director_version")?.payload).toEqual({
      p_session_id: SESSION,
      p_version_id: V1,
      p_composition_id: "comp-id",
    });
    expect(calls.some((c) => c.name === "request_render_job")).toBe(false);
  });

  it("can approve without generating audio", async () => {
    const { db } = fakeDb({ doc: await storyboardDoc(true) });
    const outcome = await approveAndBuild(db, SESSION, V1, { generateNarration: false });
    expect(voice.generateSegment).not.toHaveBeenCalled();
    expect(outcome.narration.generated).toBe(0);
  });

  it("refuses to approve without a storyboard or on a stale version", async () => {
    const { db } = fakeDb({ doc: newDocument(brief) });
    await expect(
      approveAndBuild(db, SESSION, V1, { generateNarration: false }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      approveAndBuild(db, SESSION, "66666666-6666-4666-8666-666666666666", {
        generateNarration: false,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(video.createCompositionFromSpec).not.toHaveBeenCalled();
  });
});
