import { parseWav, wavFromPcm16 } from "@imagineer/video-core";
import { describe, expect, it, vi } from "vitest";
import { VoiceError } from "../errors";
import { parseSarvamResponse, SarvamVoiceProvider } from "../providers/sarvam";
import { toSarvamLanguage } from "../providers/sarvam-catalog";
import { getVoiceProvider } from "../registry";

const KEY = "sarvam_TEST_key_0123456789abcdef";
const provider = new SarvamVoiceProvider();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
/** 0.5 s of silence as 16-bit mono WAV at 22.05 kHz. */
const wav = wavFromPcm16(new Uint8Array(22_050), 22_050);

function fetchReturning(status: number, body: unknown) {
  return vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify(body), { status }));
}

const ctx = (fetch: unknown) => ({
  apiKey: KEY,
  baseUrl: "https://api.sarvam.ai",
  fetch: fetch as typeof globalThis.fetch,
});

describe("Sarvam provider: catalogue", () => {
  it("is registered for the sarvam API Hub provider", () => {
    expect(getVoiceProvider("sarvam")).toBeInstanceOf(SarvamVoiceProvider);
    expect(provider.defaultModelId).toBe("bulbul:v4-flash");
    expect(provider.models.map((m) => m.id)).toEqual(["bulbul:v4-flash", "bulbul:v3"]);
  });

  it("lists each model's own documented speakers, never another model's", async () => {
    const v4 = await provider.listVoices({}, { modelId: "bulbul:v4-flash" });
    const v3 = await provider.listVoices({}, { modelId: "bulbul:v3" });
    expect(v3).toHaveLength(37);
    expect(v4).toHaveLength(222);
    expect(v3.map((v) => v.id)).toContain("shubh");
    expect(v4.find((v) => v.id === "shubh_enhi_ads")).toMatchObject({
      languages: ["hi-IN"],
      style: "ads",
    });
    const v3ids = new Set(v3.map((v) => v.id));
    expect(v4.some((v) => v3ids.has(v.id))).toBe(false);
    expect(await provider.listVoices({}, { modelId: "bulbul:v1" })).toEqual([]);
  });

  it("maps stored language codes to Sarvam codes", () => {
    expect(toSarvamLanguage("hi")).toBe("hi-IN");
    expect(toSarvamLanguage("en-IN")).toBe("en-IN");
    expect(toSarvamLanguage("or")).toBe("od-IN");
    expect(toSarvamLanguage("fr")).toBeNull();
  });
});

describe("Sarvam provider: synthesis", () => {
  it("sends the documented REST request and returns a WAV take with the request id", async () => {
    const fetch = fetchReturning(200, { request_id: "req_123", audios: [b64(wav)] });
    const result = await provider.synthesize(ctx(fetch), {
      text: "नमस्ते दुनिया",
      voiceId: "roopa_hi_narration",
      modelId: "bulbul:v4-flash",
      language: "hi",
      settings: { speed: 1.2, pitch: 0.1, loudness: 1.5, temperature: 0.4, sampleRate: 22050 },
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://api.sarvam.ai/text-to-speech");
    expect(new Headers(init?.headers).get("api-subscription-key")).toBe(KEY);
    expect(new Headers(init?.headers).get("authorization")).toBeNull();
    expect(JSON.parse(String(init?.body))).toEqual({
      text: "नमस्ते दुनिया",
      language_code: "hi-IN",
      model: "bulbul:v4-flash",
      speaker: "roopa_hi_narration",
      pace: 1.2,
      pitch: 0.1,
      loudness: 1.5,
      temperature: 0.4,
      speech_sample_rate: 22050,
      output_audio_codec: "wav",
    });
    expect(result).toMatchObject({
      mimeType: "audio/wav",
      sampleRate: 22_050,
      durationMs: 500,
      characters: 13,
      timingSource: "estimated",
      providerRequestId: "req_123",
      modelId: "bulbul:v4-flash",
      voiceId: "roopa_hi_narration",
    });
    expect(result.audio).toEqual(wav);
  });

  it("wraps linear16 PCM at the requested sample rate and keeps the real duration", async () => {
    const pcm = new Uint8Array(48_000); // 1 s of 16-bit mono at 24 kHz
    const fetch = fetchReturning(200, { request_id: null, audios: [b64(pcm)] });
    const result = await provider.synthesize(ctx(fetch), {
      text: "Hello",
      voiceId: "shubh",
      modelId: "bulbul:v3",
      language: "en-IN",
      settings: { sampleRate: 24000, audioCodec: "linear16" },
    });
    expect(parseWav(result.audio)).toMatchObject({ sampleRate: 24_000, durationMs: 1000 });
    expect(result.providerRequestId).toBeUndefined();
  });

  it("clamps out-of-range settings and reports it", () => {
    const { body, warnings } = provider.buildRequest({
      text: "Hi",
      voiceId: "shubh",
      modelId: "bulbul:v3",
      language: "en",
      settings: { pitch: 0.9, loudness: 3, stability: 0.5, sampleRate: 11025 },
    });
    expect(body.pitch).toBe(0.5);
    expect(body.loudness).toBe(2.5);
    expect(body.speech_sample_rate).toBeUndefined();
    expect(warnings.join(" ")).toMatch(/Pitch was limited.*Loudness was limited/s);
    expect(warnings.join(" ")).toMatch(/Stability isn't supported/);
  });

  it("rejects a speaker from the other model before any call", async () => {
    const fetch = fetchReturning(200, {});
    await expect(
      provider.synthesize(ctx(fetch), {
        text: "Hi",
        voiceId: "shubh",
        modelId: "bulbul:v4-flash",
        language: "en-IN",
      }),
    ).rejects.toMatchObject({
      code: "voice_not_found",
      message: expect.stringMatching(/bulbul:v3 voice/),
    });
    await expect(
      provider.synthesize(ctx(fetch), { text: "Hi", voiceId: "nobody", modelId: "bulbul:v3" }),
    ).rejects.toMatchObject({ code: "voice_not_found" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("enforces the 2,500 character limit and supported languages before any call", async () => {
    const fetch = fetchReturning(200, {});
    const base = { voiceId: "shubh", modelId: "bulbul:v3", language: "en-IN" };
    await expect(
      provider.synthesize(ctx(fetch), { ...base, text: "a".repeat(2501) }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      provider.synthesize(ctx(fetch), { ...base, text: "Bonjour", language: "fr" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(fetch).not.toHaveBeenCalled();
    // Exactly at the limit is allowed.
    const ok = fetchReturning(200, { audios: [b64(wav)] });
    await expect(
      provider.synthesize(ctx(ok), { ...base, text: "a".repeat(2500) }),
    ).resolves.toBeTruthy();
  });

  it("uses a persona's own language when none is set", () => {
    const { body, warnings } = provider.buildRequest({
      text: "வணக்கம்",
      voiceId: "gokul_ta_narration",
      modelId: "bulbul:v4-flash",
    });
    expect(body.language_code).toBe("ta-IN");
    expect(warnings.join(" ")).toMatch(/ta-IN/);
  });
});

describe("Sarvam provider: invalid responses and errors", () => {
  const request = { text: "Hi", voiceId: "shubh", modelId: "bulbul:v3", language: "en-IN" };

  it.each([
    ["no audio list", { request_id: "r" }],
    ["empty audio list", { audios: [] }],
    ["non-base64 audio", { audios: ["%%%not base64%%%"] }],
    ["non-WAV audio for wav codec", { audios: [b64(new TextEncoder().encode("ID3 mp3 bytes"))] }],
  ])("rejects %s", async (_name, body) => {
    await expect(
      provider.synthesize(ctx(fetchReturning(200, body)), request),
    ).rejects.toBeInstanceOf(VoiceError);
  });

  it("joins multiple WAV parts and refuses mismatched formats", () => {
    const joined = parseSarvamResponse(
      { audios: [b64(wav), b64(wav)] },
      { output_audio_codec: "wav" },
    );
    expect(parseWav(joined.audio)).toMatchObject({ durationMs: 1000 });
    const other = wavFromPcm16(new Uint8Array(100), 16_000);
    expect(() =>
      parseSarvamResponse({ audios: [b64(wav), b64(other)] }, { output_audio_codec: "wav" }),
    ).toThrow(/different formats/);
  });

  it.each([
    [403, "invalid_api_key_error", "invalid_key"],
    [429, "rate_limit_exceeded_error", "rate_limited"],
    [402, "insufficient_quota_error", "quota_exceeded"],
    [400, "invalid_request_error", "invalid_request"],
    [500, "internal_server_error", "error"],
  ])("maps HTTP %i %s to %s and keeps the request id", async (status, code, expected) => {
    const fetch = fetchReturning(status, {
      error: { message: "x", code, request_id: "20261202_abc" },
    });
    const error = await provider.synthesize(ctx(fetch), request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VoiceError);
    expect(error).toMatchObject({ code: expected, providerRequestId: "20261202_abc" });
    expect(String((error as Error).message)).not.toContain(KEY);
  });

  it("maps Sarvam's unknown-speaker 400 to voice_not_found", async () => {
    const fetch = fetchReturning(400, {
      error: { message: "Speaker 'x' is not compatible with model", code: "invalid_request_error" },
    });
    await expect(provider.synthesize(ctx(fetch), request)).rejects.toMatchObject({
      code: "voice_not_found",
    });
  });
});
