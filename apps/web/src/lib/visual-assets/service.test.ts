import {
  capabilitiesFor,
  encodePng,
  ImageGenerationError,
  MockImageProvider,
  type ImageGenerationResult,
  type ImageProvider,
  type NormalizedImageRequest,
} from "@imagineer/images";
import { beforeEach, describe, expect, it, vi } from "vitest";

const WS = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const CONN = "33333333-3333-4333-8333-333333333333";
const ATTEMPT = "44444444-4444-4444-8444-444444444444";
const C1 = "55555555-5555-4555-8555-555555555551";
const C2 = "55555555-5555-4555-8555-555555555552";
const SECRET = "sk-proj-THISISASECRETKEY1234567890";

const apiHub = vi.hoisted(() => ({
  unlockConnection: vi.fn(),
  recordUsage: vi.fn(async () => 77),
}));
const director = vi.hoisted(() => ({ loadSession: vi.fn() }));
vi.mock("@/lib/api-hub/service", () => apiHub);
vi.mock("@/lib/director/service", () => director);

import {
  generateCandidates,
  getAssetSignedUrl,
  listImageModels,
  proposeFromScene,
  reviewCandidate,
  uploadImageAsset,
  VisualAssetError,
} from "./service";
import type { DB } from "@/lib/video/service";

type Rpc = (name: string, args: Record<string, unknown>) => { data?: unknown; error?: unknown };

function fakeDb(
  options: { rpc?: Rpc; rows?: Record<string, unknown>; uploadError?: unknown } = {},
) {
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const uploads: { path: string; bytes: Uint8Array; options: unknown }[] = [];
  const signed: { path: string; ttl: number }[] = [];
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return { data: null, error: null, ...options.rpc?.(name, args) };
    }),
    from: (table: string) => {
      const result = () => ({ data: options.rows?.[table] ?? null, error: null });
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        in: () => b,
        order: () => b,
        limit: () => b,
        maybeSingle: async () => result(),
        then: (resolve: (v: unknown) => unknown) => resolve(result()),
      };
      return b;
    },
    storage: {
      from: () => ({
        upload: async (path: string, bytes: Uint8Array, opts: unknown) => {
          uploads.push({ path, bytes, options: opts });
          return { data: { path }, error: options.uploadError ?? null };
        },
        createSignedUrl: async (path: string, ttl: number) => {
          signed.push({ path, ttl });
          return { data: { signedUrl: `https://storage.test/${path}?token=t` }, error: null };
        },
      }),
    },
  };
  return { db: db as unknown as DB, rpcCalls, uploads, signed };
}

const candidateRows = (ids = [C1, C2]) =>
  ids.map((id, i) => ({
    id,
    workspace_id: WS,
    batch_id: "batch-1",
    candidate_index: i,
    prompt: "Calm abstract gradient, no text",
    negative_prompt: "text, logos",
    aspect_ratio: "16:9",
    output_format: "png",
    quality: "standard",
    params: {},
    status: "proposed",
  }));

const generationRpc =
  (outcome = "succeeded"): Rpc =>
  (name) =>
    name === "start_visual_generation"
      ? { data: ATTEMPT }
      : name === "complete_visual_candidate"
        ? { data: "asset-id" }
        : name === "finish_visual_attempt"
          ? { data: outcome }
          : {};

/** A live adapter that stands in for a real API Hub-backed provider. */
class FakeLiveOpenAI implements ImageProvider {
  readonly id = "openai" as const;
  readonly label = "OpenAI";
  readonly apiProvider = "openai" as const;
  readonly live = true;
  seen: { apiKey: string } | null = null;
  constructor(private readonly behaviour: "ok" | "fail" = "ok") {}
  isImageModel() {
    return true;
  }
  capabilities(model: string) {
    return capabilitiesFor("openai", model);
  }
  async generate(
    ctx: { apiKey: string },
    request: NormalizedImageRequest,
  ): Promise<ImageGenerationResult> {
    this.seen = { apiKey: ctx.apiKey };
    if (this.behaviour === "fail")
      throw new ImageGenerationError("invalid_key", undefined, { detail: `bad key ${SECRET}` });
    const data = encodePng(request.size.width / 16, request.size.height / 16, () => [10, 20, 30]);
    return {
      provider: "openai",
      model: request.model,
      images: Array.from({ length: request.candidates }, () => ({
        data,
        declaredMimeType: "image/png",
        revisedPrompt: "revised",
      })),
      requested: request.candidates,
      usage: { images: request.candidates },
      metadata: { requestId: "req_123" },
      licence: null,
    };
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  apiHub.unlockConnection.mockResolvedValue({
    apiKey: SECRET,
    baseUrl: "https://api.openai.com/v1",
    credentialId: CONN,
    workspaceId: WS,
    provider: "openai",
  });
});

describe("generating candidates", () => {
  it("runs the full lifecycle offline: start → validate → store privately → record → finish", async () => {
    const { db, rpcCalls, uploads } = fakeDb({
      rpc: generationRpc(),
      rows: { visual_assets: candidateRows() },
    });
    const outcome = await generateCandidates(db, {
      visualAssetIds: [C1, C2],
      provider: "mock",
      model: "mock-image-1",
    });

    expect(outcome).toMatchObject({
      attemptId: ATTEMPT,
      status: "succeeded",
      generated: [C1, C2],
      failed: [],
    });
    const start = rpcCalls.find((c) => c.name === "start_visual_generation")!;
    expect(start.args).toMatchObject({
      p_visual_asset_ids: [C1, C2],
      p_provider: "mock",
      p_model: "mock-image-1",
    });
    expect(start.args.p_request).toMatchObject({
      candidates: 2,
      aspectRatio: "16:9",
      size: { width: 512, height: 288 },
    });
    expect(uploads.map((u) => u.path)).toEqual([
      `${WS}/generated/${C1}.png`,
      `${WS}/generated/${C2}.png`,
    ]);
    expect(uploads[0]!.options).toEqual({ contentType: "image/png", upsert: false });
    const complete = rpcCalls.filter((c) => c.name === "complete_visual_candidate");
    expect(complete[0]!.args).toMatchObject({
      p_mime_type: "image/png",
      p_width: 512,
      p_height: 288,
    });
    expect(complete[0]!.args.p_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(complete[0]!.args.p_licence).toBeUndefined();
    // The mock has no API Hub connection: no keys, no usage event.
    expect(apiHub.unlockConnection).not.toHaveBeenCalled();
    expect(apiHub.recordUsage).not.toHaveBeenCalled();
    expect(rpcCalls.find((c) => c.name === "finish_visual_attempt")!.args).toMatchObject({
      p_images_billed: 2,
    });
    // Nothing is approved automatically.
    expect(rpcCalls.some((c) => c.name === "review_visual_asset")).toBe(false);
  });

  it("discards provider files that aren't valid images (e.g. SVG claiming to be PNG)", async () => {
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const { db, rpcCalls, uploads } = fakeDb({
      rpc: generationRpc("partial"),
      rows: { visual_assets: candidateRows() },
    });
    const outcome = await generateCandidates(
      db,
      { visualAssetIds: [C1, C2], provider: "mock", model: "mock-image-1" },
      {
        providers: {
          mock: new MockImageProvider({
            corrupt: (i) => (i === 1 ? { data: svg, declaredMimeType: "image/png" } : undefined!),
          }),
        },
      },
    );
    expect(outcome).toMatchObject({
      status: "partial",
      generated: [C1],
      failed: [C2],
      error: { code: "invalid_image" },
    });
    expect(uploads).toHaveLength(1);
    expect(rpcCalls.find((c) => c.name === "finish_visual_attempt")!.args).toMatchObject({
      p_error_code: "invalid_image",
    });
  });

  it("records provider failures on the attempt without storing anything", async () => {
    const { db, rpcCalls, uploads } = fakeDb({
      rpc: generationRpc("failed"),
      rows: { visual_assets: candidateRows() },
    });
    const outcome = await generateCandidates(
      db,
      { visualAssetIds: [C1, C2], provider: "mock", model: "mock-image-1" },
      {
        providers: {
          mock: new MockImageProvider({ failWith: new ImageGenerationError("content_policy") }),
        },
      },
    );
    expect(outcome).toMatchObject({
      status: "failed",
      generated: [],
      failed: [C1, C2],
      error: { code: "content_policy" },
    });
    expect(uploads).toHaveLength(0);
    expect(rpcCalls.find((c) => c.name === "finish_visual_attempt")!.args).toMatchObject({
      p_images_billed: 0,
      p_error_code: "content_policy",
    });
  });

  it("uses API Hub credentials server-side and records image usage unpriced", async () => {
    const adapter = new FakeLiveOpenAI();
    const { db, rpcCalls } = fakeDb({
      rpc: generationRpc(),
      rows: { visual_assets: candidateRows() },
    });
    const outcome = await generateCandidates(
      db,
      { visualAssetIds: [C1, C2], provider: "openai", model: "gpt-image-1", connectionId: CONN },
      { providers: { openai: adapter } },
    );
    expect(apiHub.unlockConnection).toHaveBeenCalledWith(db, CONN, expect.anything());
    expect(adapter.seen?.apiKey).toBe(SECRET);
    expect(apiHub.recordUsage).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        provider: "openai",
        model: "gpt-image-1",
        operation: "images.generate",
        unit: "images",
        outputTokens: 2,
        succeeded: true,
        credentialId: CONN,
      }),
    );
    expect(rpcCalls.find((c) => c.name === "start_visual_generation")!.args).toMatchObject({
      p_connection_provider: "openai",
      p_credential_id: CONN,
    });
    expect(rpcCalls.find((c) => c.name === "finish_visual_attempt")!.args).toMatchObject({
      p_usage_event_id: 77,
    });
    expect(
      rpcCalls.find((c) => c.name === "complete_visual_candidate")!.args.p_provenance,
    ).toMatchObject({
      provider: "openai",
      requestId: "req_123",
      revisedPrompt: "revised",
    });
    // The key never reaches the database or the caller.
    expect(JSON.stringify({ rpcCalls, outcome })).not.toContain(SECRET);
  });

  it("records failed usage and never leaks the key from provider errors", async () => {
    const { db, rpcCalls } = fakeDb({
      rpc: generationRpc("failed"),
      rows: { visual_assets: candidateRows() },
    });
    const outcome = await generateCandidates(
      db,
      { visualAssetIds: [C1, C2], provider: "openai", model: "gpt-image-1", connectionId: CONN },
      { providers: { openai: new FakeLiveOpenAI("fail") } },
    );
    expect(outcome.error?.code).toBe("invalid_key");
    expect(apiHub.recordUsage).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ succeeded: false, outputTokens: 0 }),
    );
    expect(JSON.stringify({ rpcCalls, outcome })).not.toContain(SECRET);
  });

  it("refuses providers without live calls before starting an attempt or decrypting keys", async () => {
    const { db, rpcCalls } = fakeDb({
      rpc: generationRpc(),
      rows: { visual_assets: candidateRows() },
    });
    await expect(
      generateCandidates(db, {
        visualAssetIds: [C1],
        provider: "openai",
        model: "gpt-image-1",
        connectionId: CONN,
      }),
    ).rejects.toMatchObject({ code: "provider", detail: "not_enabled" });
    await expect(
      generateCandidates(db, {
        visualAssetIds: [C1],
        provider: "gemini",
        model: "imagen-3.0-generate-002",
        connectionId: CONN,
      }),
    ).rejects.toMatchObject({ code: "provider" });
    expect(rpcCalls).toHaveLength(0);
    expect(apiHub.unlockConnection).not.toHaveBeenCalled();
  });

  it("validates the request against the model before starting", async () => {
    const rows = candidateRows();
    rows[0]!.output_format = "webp";
    rows[1]!.output_format = "webp";
    const { db, rpcCalls } = fakeDb({ rpc: generationRpc(), rows: { visual_assets: rows } });
    await expect(
      generateCandidates(db, { visualAssetIds: [C1, C2], provider: "mock", model: "mock-image-1" }),
    ).rejects.toMatchObject({ code: "invalid", message: expect.stringMatching(/WEBP/) });
    await expect(
      generateCandidates(db, { visualAssetIds: [], provider: "mock", model: "mock-image-1" }),
    ).rejects.toBeInstanceOf(VisualAssetError);
    expect(rpcCalls).toHaveLength(0);
  });

  it("maps database refusals (permissions, limits, lifecycle) to friendly errors", async () => {
    const start = (error: { code: string; message?: string }) =>
      generateCandidates(
        fakeDb({
          rpc: (n) => (n === "start_visual_generation" ? { error } : {}),
          rows: { visual_assets: candidateRows() },
        }).db,
        { visualAssetIds: [C1, C2], provider: "mock", model: "mock-image-1" },
      );
    await expect(start({ code: "42501" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(start({ code: "54000" })).rejects.toMatchObject({ code: "limit" });
    await expect(
      start({ code: "22023", message: "Only proposed or failed candidates can be generated" }),
    ).rejects.toMatchObject({
      code: "invalid",
      message: "Only proposed or failed candidates can be generated",
    });
  });
});

describe("uploads", () => {
  const png = encodePng(64, 48, () => [1, 2, 3]);
  const uploadRpc: Rpc = (name) =>
    name === "create_asset_upload"
      ? { data: [{ id: "asset-1", storage_path: `${WS}/uploads/asset-1.png` }] }
      : { data: true };

  it("validates bytes, registers, stores at the assigned path and completes", async () => {
    const { db, rpcCalls, uploads } = fakeDb({ rpc: uploadRpc });
    const result = await uploadImageAsset(db, {
      workspaceId: WS,
      projectId: PROJECT,
      name: "hero\u0000.png",
      bytes: png,
      declaredMimeType: "image/png",
    });
    expect(result).toEqual({ id: "asset-1", width: 64, height: 48, mimeType: "image/png" });
    expect(rpcCalls[0]).toMatchObject({
      name: "create_asset_upload",
      args: {
        p_workspace_id: WS,
        p_name: "hero.png",
        p_mime_type: "image/png",
        p_width: 64,
        p_height: 48,
        p_byte_size: png.length,
      },
    });
    expect(uploads[0]).toMatchObject({
      path: `${WS}/uploads/asset-1.png`,
      options: { contentType: "image/png", upsert: false },
    });
    expect(rpcCalls[1]).toMatchObject({
      name: "complete_asset_upload",
      args: { p_asset_id: "asset-1" },
    });
  });

  it("rejects invalid files before touching the database or storage", async () => {
    const { db, rpcCalls, uploads } = fakeDb({ rpc: uploadRpc });
    const svg = new TextEncoder().encode("<svg onload=alert(1)></svg>");
    await expect(
      uploadImageAsset(db, {
        workspaceId: WS,
        name: "x.svg",
        bytes: svg,
        declaredMimeType: "image/svg+xml",
      }),
    ).rejects.toMatchObject({
      code: "invalid",
      detail: "unsupported_format",
    });
    await expect(
      uploadImageAsset(db, {
        workspaceId: WS,
        name: "x.jpg",
        bytes: png,
        declaredMimeType: "image/jpeg",
      }),
    ).rejects.toMatchObject({
      detail: "mime_mismatch",
    });
    await expect(
      uploadImageAsset(db, { workspaceId: WS, name: "x.png", bytes: png.subarray(0, 40) }),
    ).rejects.toMatchObject({
      detail: "corrupt",
    });
    await expect(
      uploadImageAsset(db, {
        workspaceId: WS,
        name: "x.png",
        bytes: encodePng(8, 8, () => [0, 0, 0]),
      }),
    ).rejects.toMatchObject({
      detail: "dimensions",
    });
    expect(rpcCalls).toHaveLength(0);
    expect(uploads).toHaveLength(0);
  });

  it("surfaces storage failures", async () => {
    const { db } = fakeDb({ rpc: uploadRpc, uploadError: { message: "denied" } });
    await expect(
      uploadImageAsset(db, { workspaceId: WS, name: "x.png", bytes: png }),
    ).rejects.toMatchObject({ code: "unknown" });
  });
});

describe("access, review and proposals", () => {
  it("signs short-lived URLs only for ready assets", async () => {
    const ready = fakeDb({
      rows: { assets: { storage_path: `${WS}/uploads/a.png`, status: "ready" } },
    });
    expect(await getAssetSignedUrl(ready.db, "a")).toContain(`${WS}/uploads/a.png`);
    expect(ready.signed[0]!.ttl).toBe(300);
    const pending = fakeDb({
      rows: { assets: { storage_path: `${WS}/uploads/a.png`, status: "pending" } },
    });
    expect(await getAssetSignedUrl(pending.db, "a")).toBeNull();
    expect(await getAssetSignedUrl(fakeDb().db, "missing")).toBeNull();
  });

  it("passes review decisions to the lifecycle RPC (which enforces roles)", async () => {
    const { db, rpcCalls } = fakeDb({ rpc: () => ({ data: "approved" }) });
    expect(await reviewCandidate(db, C1, "approve", "Good")).toBe("approved");
    expect(rpcCalls[0]).toEqual({
      name: "review_visual_asset",
      args: { p_visual_asset_id: C1, p_decision: "approve", p_note: "Good" },
    });
    const viewer = fakeDb({ rpc: () => ({ error: { code: "42501" } }) });
    await expect(reviewCandidate(viewer.db, C1, "approve")).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("proposes prompts from the current storyboard scene with its provenance", async () => {
    director.loadSession.mockResolvedValue({
      session: { projectId: PROJECT },
      current: {
        id: "version-7",
        document: {
          brief: {
            idea: "Friday demos",
            tone: "warm",
            audience: "teams",
            platform: "youtube",
            aspect: "16:9",
          },
          storyboard: {
            palette: "ocean",
            scenes: [
              {
                id: "s2",
                title: "Problem",
                purpose: "problem",
                visual: { layout: "title", headline: "Meetings drag", background: "glow" },
              },
            ],
          },
        },
      },
    });
    const { db, rpcCalls } = fakeDb({ rpc: () => ({ data: [C1, C2] }) });
    const result = await proposeFromScene(db, {
      sessionId: "session-1",
      sceneId: "s2",
      candidates: 2,
    });
    expect(result.ids).toEqual([C1, C2]);
    expect(rpcCalls[0]!.args).toMatchObject({
      p_project_id: PROJECT,
      p_candidates: 2,
      p_aspect_ratio: "16:9",
      p_source_session_id: "session-1",
      p_source_version_id: "version-7",
      p_source_scene_id: "s2",
    });
    expect(String(rpcCalls[0]!.args.p_prompt)).toMatch(/teal/);
    await expect(
      proposeFromScene(db, { sessionId: "session-1", sceneId: "nope", candidates: 1 }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("lists image models from API Hub connections plus the offline generator", async () => {
    const { db } = fakeDb({
      rows: {
        api_credentials: [
          {
            id: CONN,
            label: "OpenAI prod",
            provider: "openai",
            api_credential_models: [{ model_id: "gpt-4o" }, { model_id: "gpt-image-1" }],
          },
        ],
      },
    });
    const models = await listImageModels(db, WS);
    expect(models.map((m) => [m.provider, m.id, m.live])).toEqual([
      ["openai", "gpt-image-1", false],
      ["mock", "mock-image-1", true],
    ]);
    expect(models[0]!.connectionLabel).toBe("OpenAI prod");
  });
});
