import { assertComposition, type CompositionInput } from "@imagineer/video-core";
import { describe, expect, it, vi } from "vitest";
import { encryptSecret, generateEncryptionKey, parseKeyRing } from "@/lib/api-hub/crypto";
import type { DB } from "@/lib/video/service";
import {
  generateSegment,
  isMockVoiceEnabled,
  listVoiceConnections,
  placeTakeOnComposition,
  resolveVoiceAssetUrls,
} from "./service";

const WS = "11111111-1111-4111-8111-111111111111";
const SEG = "22222222-2222-4222-8222-222222222222";
const GEN = "33333333-3333-4333-8333-333333333333";
const CRED = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";
const SECRET = "sk_eleven_SECRET_value_0123456789";

interface Call {
  kind: string;
  name: string;
  payload?: unknown;
}

function fakeDb(
  tables: Record<string, unknown>,
  rpcResults: Record<string, { data?: unknown; error?: unknown }> = {},
) {
  const calls: Call[] = [];
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: USER } } }) },
    rpc: vi.fn(async (name: string, args: unknown) => {
      calls.push({ kind: "rpc", name, payload: args });
      return { data: null, error: null, ...rpcResults[name] };
    }),
    from(table: string) {
      const b: Record<string, unknown> = {};
      const result = () => ({ data: tables[table] ?? null, error: null });
      for (const m of ["select", "eq", "in", "order", "lte", "limit"]) b[m] = () => b;
      b.insert = (payload: unknown) => (calls.push({ kind: "insert", name: table, payload }), b);
      b.maybeSingle = async () => result();
      b.single = async () => result();
      b.then = (resolve: (v: unknown) => unknown) => resolve(result());
      return b;
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, body: Uint8Array, options: unknown) => {
          calls.push({
            kind: "upload",
            name: `${bucket}:${path}`,
            payload: { bytes: body.length, options },
          });
          return { error: null };
        },
        createSignedUrls: async (paths: string[]) => ({
          data: paths.map((path) => ({ path, signedUrl: `https://storage.test/${path}?sig` })),
          error: null,
        }),
      }),
    },
  };
  return { db: db as unknown as DB, calls };
}

const mockSegment = {
  id: SEG,
  workspace_id: WS,
  composition_id: null,
  script: "Welcome to the show.",
  language: "en",
  voice_provider: "mock",
  credential_id: null,
  voice_id: "mock-aria",
  voice_name: "Aria (mock)",
  model_id: null,
  settings: { speed: 1.1, emotion: "happy" },
  voice_characters: null,
};

describe("generateSegment", () => {
  it("generates with the mock provider, stores WAV at the take's path and selects it", async () => {
    const { db, calls } = fakeDb(
      { narration_segments: mockSegment },
      { start_voice_generation: { data: GEN }, complete_voice_generation: { data: true } },
    );
    const outcome = await generateSegment(db, SEG);

    expect(outcome).toMatchObject({ status: "succeeded", generationId: GEN });
    expect(calls.find((c) => c.name === "start_voice_generation")?.payload).toMatchObject({
      p_segment_id: SEG,
      p_voice_provider: "mock",
      p_voice_id: "mock-aria",
      p_script: "Welcome to the show.",
      p_language: "en",
      p_settings: { speed: 1.1, emotion: "happy" },
    });
    const upload = calls.find((c) => c.kind === "upload")!;
    expect(upload.name).toBe(`voice:${WS}/${SEG}/${GEN}.wav`);
    expect(upload.payload).toMatchObject({ options: { contentType: "audio/wav", upsert: false } });
    expect(calls.find((c) => c.name === "complete_voice_generation")?.payload).toMatchObject({
      p_generation_id: GEN,
      p_storage_path: `${WS}/${SEG}/${GEN}.wav`,
      p_mime_type: "audio/wav",
      p_timing_source: "provider",
      p_words: expect.arrayContaining([expect.objectContaining({ text: "Welcome" })]),
    });
    // The mock is free: no usage event.
    expect(calls.some((c) => c.name === "api_usage_events")).toBe(false);
  });

  it("uses the encrypted API Hub key server-side only and records characters as usage", async () => {
    const keyRing = parseKeyRing(`k1:${generateEncryptionKey()}`)!;
    const encrypted = encryptSecret(SECRET, { workspaceId: WS, credentialId: CRED }, keyRing);
    const providerFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("xi-api-key")).toBe(SECRET);
      const pcm = btoa(String.fromCharCode(...new Uint8Array(24_000)));
      return new Response(JSON.stringify({ audio_base64: pcm, alignment: null }), { status: 200 });
    });
    const { db, calls } = fakeDb(
      {
        narration_segments: {
          ...mockSegment,
          voice_provider: "elevenlabs",
          credential_id: CRED,
          voice_id: "el-voice",
          settings: { stability: 0.4 },
        },
      },
      {
        get_api_credential_secret: {
          data: [
            {
              credential_id: CRED,
              workspace_id: WS,
              provider: "elevenlabs",
              base_url: null,
              ciphertext: encrypted.ciphertext,
              iv: encrypted.iv,
              auth_tag: encrypted.authTag,
              key_id: encrypted.keyId,
            },
          ],
        },
        start_voice_generation: { data: GEN },
        complete_voice_generation: { data: true },
      },
    );

    const outcome = await generateSegment(db, SEG, {
      keyRing,
      fetch: providerFetch as unknown as typeof fetch,
    });
    expect(outcome).toMatchObject({ status: "succeeded", durationMs: 500 });
    expect(providerFetch).toHaveBeenCalledOnce();
    expect(calls.find((c) => c.name === "start_voice_generation")?.payload).toMatchObject({
      p_voice_provider: "elevenlabs",
      p_connection_provider: "elevenlabs",
      p_credential_id: CRED,
      p_model_id: "eleven_multilingual_v2",
    });
    expect(calls.find((c) => c.name === "api_usage_events")?.payload).toMatchObject({
      provider: "elevenlabs",
      operation: "voice.tts",
      unit: "characters",
      input_tokens: 20,
      succeeded: true,
      credential_id: CRED,
    });
    expect(JSON.stringify(calls)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
  });

  describe("Sarvam AI", () => {
    const SARVAM_KEY = "sarvam_SECRET_subscription_key_0123";
    const sarvamDb = (rpc: Record<string, { data?: unknown; error?: unknown }>) => {
      const keyRing = parseKeyRing(`k1:${generateEncryptionKey()}`)!;
      const encrypted = encryptSecret(SARVAM_KEY, { workspaceId: WS, credentialId: CRED }, keyRing);
      const fake = fakeDb(
        {
          narration_segments: {
            ...mockSegment,
            script: "नमस्ते, स्वागत है।",
            language: "hi-IN",
            voice_provider: "sarvam",
            credential_id: CRED,
            voice_id: "roopa_hi_narration",
            voice_name: "Roopa · narration",
            model_id: "bulbul:v4-flash",
            settings: { speed: 1.1, pitch: 0.2, loudness: 1.2 },
          },
        },
        {
          get_api_credential_secret: {
            data: [
              {
                credential_id: CRED,
                workspace_id: WS,
                provider: "sarvam",
                base_url: null,
                ciphertext: encrypted.ciphertext,
                iv: encrypted.iv,
                auth_tag: encrypted.authTag,
                key_id: encrypted.keyId,
              },
            ],
          },
          start_voice_generation: { data: GEN },
          ...rpc,
        },
      );
      return { ...fake, keyRing };
    };

    it("generates through the API Hub key and stores the WAV take with its request id", async () => {
      // 16-bit mono WAV, 22.05 kHz, 0.5 s.
      const pcm = new Uint8Array(22_050);
      const header = new Uint8Array(44);
      const v = new DataView(header.buffer);
      [..."RIFF"].forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
      v.setUint32(4, 36 + pcm.length, true);
      [..."WAVEfmt "].forEach((c, i) => v.setUint8(8 + i, c.charCodeAt(0)));
      v.setUint32(16, 16, true);
      v.setUint16(20, 1, true);
      v.setUint16(22, 1, true);
      v.setUint32(24, 22_050, true);
      v.setUint32(28, 44_100, true);
      v.setUint16(32, 2, true);
      v.setUint16(34, 16, true);
      [..."data"].forEach((c, i) => v.setUint8(36 + i, c.charCodeAt(0)));
      v.setUint32(40, pcm.length, true);
      const wav = new Uint8Array([...header, ...pcm]);
      const providerFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toBe("https://api.sarvam.ai/text-to-speech");
        expect(new Headers(init?.headers).get("api-subscription-key")).toBe(SARVAM_KEY);
        expect(JSON.parse(String(init?.body))).toMatchObject({
          model: "bulbul:v4-flash",
          speaker: "roopa_hi_narration",
          language_code: "hi-IN",
          pace: 1.1,
          pitch: 0.2,
          loudness: 1.2,
        });
        return new Response(
          JSON.stringify({
            request_id: "20261202_req-ok",
            audios: [btoa(String.fromCharCode(...wav))],
          }),
          { status: 200 },
        );
      });
      const { db, calls, keyRing } = sarvamDb({ complete_voice_generation: { data: true } });

      const outcome = await generateSegment(db, SEG, {
        keyRing,
        fetch: providerFetch as unknown as typeof fetch,
      });
      expect(outcome).toMatchObject({ status: "succeeded", generationId: GEN, durationMs: 500 });
      expect(calls.find((c) => c.name === "start_voice_generation")?.payload).toMatchObject({
        p_voice_provider: "sarvam",
        p_connection_provider: "sarvam",
        p_credential_id: CRED,
        p_model_id: "bulbul:v4-flash",
        p_voice_id: "roopa_hi_narration",
        p_language: "hi-IN",
        p_settings: { speed: 1.1, pitch: 0.2, loudness: 1.2 },
      });
      expect(calls.find((c) => c.kind === "upload")).toMatchObject({
        name: `voice:${WS}/${SEG}/${GEN}.wav`,
        payload: { bytes: wav.length, options: { contentType: "audio/wav", upsert: false } },
      });
      expect(calls.find((c) => c.name === "complete_voice_generation")?.payload).toMatchObject({
        p_sample_rate: 22_050,
        p_duration_ms: 500,
        p_characters: "नमस्ते, स्वागत है।".length,
        p_timing_source: "estimated",
        p_provider_request_id: "20261202_req-ok",
      });
      expect(calls.find((c) => c.name === "api_usage_events")?.payload).toMatchObject({
        provider: "sarvam",
        model: "bulbul:v4-flash",
        operation: "voice.tts",
        unit: "characters",
        input_tokens: "नमस्ते, स्वागत है।".length,
        succeeded: true,
        credential_id: CRED,
        workspace_id: WS,
        cost_usd: null,
        provider_request_id: "20261202_req-ok",
      });
      expect(JSON.stringify(calls)).not.toContain(SARVAM_KEY);
    });

    it("records a failed take and failed usage with Sarvam's request id", async () => {
      const providerFetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                message: "Rate limit exceeded",
                code: "rate_limit_exceeded_error",
                request_id: "20261202_req-429",
              },
            }),
            { status: 429 },
          ),
      );
      const { db, calls, keyRing } = sarvamDb({});
      const outcome = await generateSegment(db, SEG, {
        keyRing,
        fetch: providerFetch as unknown as typeof fetch,
      });
      expect(outcome).toMatchObject({ status: "failed", code: "rate_limited" });
      expect(calls.find((c) => c.name === "fail_voice_generation")?.payload).toMatchObject({
        p_error_code: "rate_limited",
        p_provider_request_id: "20261202_req-429",
      });
      expect(calls.find((c) => c.name === "api_usage_events")?.payload).toMatchObject({
        provider: "sarvam",
        succeeded: false,
        provider_request_id: "20261202_req-429",
      });
      expect(calls.some((c) => c.kind === "upload")).toBe(false);
      expect(JSON.stringify(calls)).not.toContain(SARVAM_KEY);
    });
  });

  it("records failures as failed takes without touching storage", async () => {
    const { db, calls } = fakeDb(
      {
        narration_segments: { ...mockSegment, script: "Fail please [[mock:error:quota_exceeded]]" },
      },
      { start_voice_generation: { data: GEN } },
    );
    const outcome = await generateSegment(db, SEG);
    expect(outcome).toMatchObject({ status: "failed", generationId: GEN, code: "quota_exceeded" });
    expect(calls.find((c) => c.name === "fail_voice_generation")?.payload).toMatchObject({
      p_generation_id: GEN,
      p_error_code: "quota_exceeded",
    });
    expect(calls.some((c) => c.kind === "upload")).toBe(false);
  });

  it("explains when a character's connection was removed", async () => {
    const { db } = fakeDb({
      narration_segments: { ...mockSegment, voice_provider: "elevenlabs", credential_id: null },
    });
    expect(await generateSegment(db, SEG)).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/connection was removed/),
    });
  });

  it("maps the workspace generation limit", async () => {
    const { db } = fakeDb(
      { narration_segments: mockSegment },
      { start_voice_generation: { error: { code: "54000" } } },
    );
    expect(await generateSegment(db, SEG)).toMatchObject({
      status: "failed",
      code: "rate_limited",
    });
  });
});

describe("timeline placement", () => {
  const base = (overrides: Partial<CompositionInput> = {}) =>
    assertComposition({
      schemaVersion: 1,
      name: "Doc",
      width: 640,
      height: 360,
      fps: 30,
      scenes: [
        { id: "intro", durationInFrames: 60, layers: [] },
        { id: "main", durationInFrames: 60, layers: [] },
      ],
      subtitles: [{ startFrame: 70, endFrame: 80, text: "Old caption" }],
      ...overrides,
    });
  const take = {
    segmentId: SEG,
    generationId: GEN,
    durationMs: 3000,
    role: "voiceover" as const,
    sceneId: "main",
    speaker: "Narrator",
    label: "Hello there. General overview.",
    words: [
      { text: "Hello", startMs: 0, endMs: 300 },
      { text: "there.", startMs: 350, endMs: 700 },
      { text: "General", startMs: 900, endMs: 1300 },
      { text: "overview.", startMs: 1350, endMs: 2000 },
    ],
  };

  it("adds a scene-anchored voice track, fits the scene and adds subtitles", () => {
    const next = placeTakeOnComposition(base(), take, { fitScene: true, subtitles: true });
    expect(next.assets[`voice-${SEG.slice(0, 8)}`]).toMatchObject({
      kind: "voice",
      generationId: GEN,
      durationMs: 3000,
    });
    expect(next.audio[0]).toMatchObject({
      role: "voiceover",
      sceneId: "main",
      startFrame: 8,
      speaker: "Narrator",
      segmentId: SEG,
    });
    // 8 + 90 frames of speech + 15 padding
    expect(next.scenes[1]!.durationInFrames).toBe(113);
    expect(next.subtitles.map((s) => s.text)).toEqual(["Hello there.", "General overview."]);
    expect(next.subtitles[0]!.startFrame).toBe(68);
  });

  it("regenerating swaps audio but keeps the editor's timing", () => {
    const first = placeTakeOnComposition(base(), take, { fitScene: false, subtitles: false });
    const moved = { ...first, audio: first.audio.map((t) => ({ ...t, startFrame: 20 })) };
    const NEW_GEN = "66666666-6666-4666-8666-666666666666";
    const next = placeTakeOnComposition(
      moved,
      { ...take, generationId: NEW_GEN, durationMs: 1000 },
      { fitScene: false, subtitles: false },
    );
    expect(next.audio).toHaveLength(1);
    expect(next.audio[0]!.startFrame).toBe(20);
    expect(next.assets[next.audio[0]!.assetId]).toMatchObject({
      generationId: NEW_GEN,
      durationMs: 1000,
    });
  });
});

describe("connections and previews", () => {
  it("offers only voice-capable connections plus the mock in development", async () => {
    const { db } = fakeDb({
      api_credentials: [
        { id: CRED, label: "Voices", provider: "elevenlabs", status: "healthy" },
        { id: "x", label: "Local", provider: "openai_compatible", status: "untested" },
        { id: "s", label: "Indic", provider: "sarvam", status: "healthy" },
      ],
    });
    const options = await listVoiceConnections(db, WS);
    expect(options.map((o) => [o.id, o.providerName])).toEqual([
      [CRED, "ElevenLabs"],
      ["x", "Custom endpoint (self-hosted)"],
      ["s", "Sarvam AI"],
      ["mock", "Mock voice (offline)"],
    ]);
    expect(options[0]!.capabilities.timestamps).toBe(true);
    const sarvam = options.find((o) => o.id === "s")!;
    expect(sarvam.defaultModelId).toBe("bulbul:v4-flash");
    expect(sarvam.models.map((m) => m.id)).toEqual(["bulbul:v4-flash", "bulbul:v3"]);
    expect(sarvam.capabilities.timestamps).toBe(false);
    expect(sarvam.capabilities.languages?.map((l) => l.code)).toContain("ta-IN");
  });

  it("gates the mock provider by environment", () => {
    expect(isMockVoiceEnabled({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBe(true);
    expect(isMockVoiceEnabled({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe(false);
    expect(
      isMockVoiceEnabled({
        NODE_ENV: "production",
        VOICE_MOCK_PROVIDER: "true",
      } as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(
      isMockVoiceEnabled({
        NODE_ENV: "development",
        VOICE_MOCK_PROVIDER: "false",
      } as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it("signs URLs only for takes the workspace query returns", async () => {
    const c = assertComposition({
      schemaVersion: 1,
      name: "x",
      width: 64,
      height: 36,
      fps: 10,
      scenes: [{ id: "s", durationInFrames: 10, layers: [] }],
      assets: {
        mine: { kind: "voice", generationId: GEN, durationMs: 100 },
        foreign: {
          kind: "voice",
          generationId: "77777777-7777-4777-8777-777777777777",
          durationMs: 100,
        },
      },
    });
    // The DB (RLS + workspace filter) only returns this workspace's take.
    const { db } = fakeDb({
      voice_generations: [{ id: GEN, storage_path: `${WS}/${SEG}/${GEN}.wav` }],
    });
    expect(await resolveVoiceAssetUrls(db, WS, c)).toEqual({
      mine: `https://storage.test/${WS}/${SEG}/${GEN}.wav?sig`,
    });
    expect(await resolveVoiceAssetUrls(db, WS, null)).toEqual({});
  });
});
