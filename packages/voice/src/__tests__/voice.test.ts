import { parseWav, wavFromPcm16 } from "@imagineer/video-core";
import { describe, expect, it } from "vitest";
import { toVoiceError, VoiceError } from "../errors";
import { ELEVENLABS_OUTPUT_FORMAT, ElevenLabsVoiceProvider } from "../providers/elevenlabs";
import { MockVoiceProvider } from "../providers/mock";
import { OpenAISpeechProvider, OPENAI_VOICES } from "../providers/openai-speech";
import { getVoiceProvider, VOICE_PROVIDERS } from "../registry";
import { normalizeSettings, voiceSettingsSchema } from "../settings";
import { estimateWordTimings, wordsFromCharacterAlignment } from "../timing";
import { fakeFetch, pcmBase64 } from "./helpers";
import { ProviderError } from "@imagineer/providers";

const KEY = "sk_test_0123456789abcdef0123456789";

describe("settings normalisation", () => {
  it("drops unsupported settings with explanations and clamps ranges", () => {
    const caps = new OpenAISpeechProvider("openai").capabilities("tts-1");
    const { settings, warnings } = normalizeSettings(
      caps,
      { stability: 0.4, speed: 9, emotion: "happy", delivery: "warm" },
      "OpenAI",
    );
    expect(settings).toEqual({ speed: 4 });
    expect(warnings).toEqual(
      expect.arrayContaining([
        "Stability isn't supported by OpenAI and was ignored.",
        "Delivery direction isn't supported by OpenAI and was ignored.",
        "Emotion isn't supported by OpenAI and was ignored.",
        "Speed was limited to 4 (supported range 0.25–4).",
      ]),
    );
  });

  it("treats neutral emotion as the default", () => {
    const caps = new MockVoiceProvider().capabilities();
    expect(normalizeSettings(caps, { emotion: "neutral" }).settings).toEqual({});
  });

  it("validates the provider-neutral schema", () => {
    expect(voiceSettingsSchema.safeParse({ stability: 2 }).success).toBe(false);
    expect(voiceSettingsSchema.safeParse({ emotion: "furious" }).success).toBe(false);
    expect(voiceSettingsSchema.parse({ speed: 1.1, emotion: "calm" })).toEqual({
      speed: 1.1,
      emotion: "calm",
    });
  });
});

describe("timing", () => {
  it("groups character alignment into words", () => {
    const chars = [..."Hi there"];
    const starts = chars.map((_, i) => i * 0.1);
    const ends = chars.map((_, i) => i * 0.1 + 0.08);
    expect(wordsFromCharacterAlignment(chars, starts, ends)).toEqual([
      { text: "Hi", startMs: 0, endMs: 180 },
      { text: "there", startMs: 300, endMs: 780 },
    ]);
  });

  it("estimates monotonic timings inside the audio duration", () => {
    const words = estimateWordTimings("Hello world. This is a longer sentence.", 3000);
    expect(words).toHaveLength(7);
    for (let i = 1; i < words.length; i++)
      expect(words[i]!.startMs).toBeGreaterThanOrEqual(words[i - 1]!.endMs);
    expect(words.at(-1)!.endMs).toBeLessThanOrEqual(3000);
    expect(estimateWordTimings("", 1000)).toEqual([]);
  });
});

describe("mock provider", () => {
  const mock = new MockVoiceProvider();

  it("generates deterministic WAV speech with exact word timings", async () => {
    const a = await mock.synthesize(
      {},
      { text: "Welcome to Imagineer Labs.", voiceId: "mock-aria" },
    );
    const b = await mock.synthesize(
      {},
      { text: "Welcome to Imagineer Labs.", voiceId: "mock-aria" },
    );
    expect(a.audio).toEqual(b.audio);
    expect(parseWav(a.audio)?.durationMs).toBe(a.durationMs);
    expect(a.words.map((w) => w.text)).toEqual(["Welcome", "to", "Imagineer", "Labs."]);
    expect(a.words.at(-1)!.endMs).toBeLessThan(a.durationMs);
    expect(a).toMatchObject({
      mimeType: "audio/wav",
      timingSource: "provider",
      characters: 26,
      voiceId: "mock-aria",
    });
  });

  it("varies by voice, speed and emotion", async () => {
    const base = await mock.synthesize({}, { text: "One two three", voiceId: "mock-bram" });
    const fast = await mock.synthesize(
      {},
      { text: "One two three", voiceId: "mock-bram", settings: { speed: 2 } },
    );
    const other = await mock.synthesize(
      {},
      { text: "One two three", voiceId: "mock-cleo", settings: { emotion: "excited" } },
    );
    expect(fast.durationMs).toBeLessThan(base.durationMs * 0.7);
    expect(other.audio).not.toEqual(base.audio);
    expect(other.appliedSettings).toEqual({ emotion: "excited" });
  });

  it("supports previews, voice listing and error simulation", async () => {
    const voices = await mock.listVoices();
    expect(voices).toHaveLength(4);
    expect(voices[0]).not.toHaveProperty("pitch");
    expect((await mock.previewVoice({}, voices[0]!)).kind).toBe("audio");
    await expect(mock.synthesize({}, { text: "x", voiceId: "nope" })).rejects.toMatchObject({
      code: "voice_not_found",
    });
    await expect(
      mock.synthesize({}, { text: "hi [[mock:error:quota_exceeded]]", voiceId: "mock-aria" }),
    ).rejects.toMatchObject({
      code: "quota_exceeded",
      retryable: false,
    });
  });
});

describe("ElevenLabs provider", () => {
  const eleven = new ElevenLabsVoiceProvider();
  const ctx = (fetch: typeof globalThis.fetch) => ({
    apiKey: KEY,
    baseUrl: "https://api.elevenlabs.io/v1",
    fetch,
  });

  it("synthesizes with timestamps, PCM output and mapped settings", async () => {
    const chars = [..."Hello world"];
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      body: {
        audio_base64: pcmBase64(1.25),
        alignment: {
          characters: chars,
          character_start_times_seconds: chars.map((_, i) => i * 0.1),
          character_end_times_seconds: chars.map((_, i) => i * 0.1 + 0.09),
        },
      },
    }));
    const result = await eleven.synthesize(ctx(fetch), {
      text: "Hello world",
      voiceId: "voice/123",
      modelId: "eleven_multilingual_v2",
      language: "fr",
      settings: {
        stability: 0.4,
        similarity: 0.8,
        style: 0.2,
        speed: 1.5,
        speakerBoost: true,
        seed: 7,
        emotion: "happy",
      },
      previousText: "Earlier line.",
    });

    const req = requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe(
      `https://api.elevenlabs.io/v1/text-to-speech/voice%2F123/with-timestamps?output_format=${ELEVENLABS_OUTPUT_FORMAT}`,
    );
    expect(req.headers["xi-api-key"]).toBe(KEY);
    expect(req.body).toEqual({
      text: "Hello world",
      model_id: "eleven_multilingual_v2",
      voice_settings: {
        stability: 0.4,
        similarity_boost: 0.8,
        style: 0.2,
        use_speaker_boost: true,
        speed: 1.2,
      },
      seed: 7,
      previous_text: "Earlier line.",
    });
    expect(result.durationMs).toBe(1250);
    expect(result.words).toEqual([
      { text: "Hello", startMs: 0, endMs: 490 },
      { text: "world", startMs: 600, endMs: 1090 },
    ]);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Speed was limited to 1.2/),
        expect.stringMatching(/Emotion isn't supported/),
        expect.stringMatching(/detects the language/),
      ]),
    );
  });

  it("uses audio tags for emotion and language codes on v3", async () => {
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      body: { audio_base64: pcmBase64(0.5), alignment: null },
    }));
    const result = await eleven.synthesize(ctx(fetch), {
      text: "We did it!",
      voiceId: "v",
      modelId: "eleven_v3",
      language: "es",
      settings: { emotion: "excited", stability: 0.3, similarity: 0.5 },
    });
    expect(requests[0]!.body).toMatchObject({
      text: "[excited] We did it!",
      language_code: "es",
      voice_settings: { stability: 0.5 },
    });
    expect(result.warnings.join(" ")).toMatch(/Similarity isn't supported/);
    expect(result.words).toEqual([]);
  });

  it("lists voices across pages with previews and languages", async () => {
    const { fetch, requests } = fakeFetch((url) =>
      url.includes("next_page_token")
        ? { status: 200, body: { voices: [{ voice_id: "b", name: "Bea" }], has_more: false } }
        : {
            status: 200,
            body: {
              voices: [
                {
                  voice_id: "a",
                  name: "Ann",
                  category: "premade",
                  preview_url: "https://cdn.example/a.mp3",
                  labels: { gender: "female", accent: "british" },
                  verified_languages: [{ language: "en" }, { language: "fr" }, { language: "en" }],
                },
              ],
              has_more: true,
              next_page_token: "p2",
            },
          },
    );
    const voices = await eleven.listVoices(ctx(fetch));
    expect(requests[0]!.url).toBe("https://api.elevenlabs.io/v2/voices?page_size=100");
    expect(voices).toEqual([
      {
        id: "a",
        name: "Ann",
        description: undefined,
        gender: "female",
        accent: "british",
        age: undefined,
        category: "premade",
        languages: ["en", "fr"],
        previewUrl: "https://cdn.example/a.mp3",
      },
      expect.objectContaining({ id: "b", name: "Bea" }),
    ]);
    expect(await eleven.previewVoice(ctx(fetch), voices[0]!)).toEqual({
      kind: "url",
      url: "https://cdn.example/a.mp3",
    });
    expect(await eleven.previewVoice(ctx(fetch), voices[1]!)).toEqual({ kind: "none" });
  });

  it.each([
    [
      401,
      { detail: { status: "quota_exceeded", message: "This request exceeds your quota" } },
      "quota_exceeded",
    ],
    [401, { detail: { status: "invalid_api_key" } }, "invalid_key"],
    [404, { detail: { status: "voice_not_found" } }, "voice_not_found"],
    [422, { detail: [{ msg: "bad" }] }, "invalid_request"],
    [429, {}, "rate_limited"],
    [500, {}, "error"],
  ] as const)("maps HTTP %i to %s without leaking the key", async (status, body, code) => {
    const { fetch } = fakeFetch(() => ({ status, body: { ...body, echoed: KEY } }));
    const error = await eleven
      .synthesize(ctx(fetch), { text: "hi", voiceId: "v" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VoiceError);
    expect((error as VoiceError).code).toBe(code);
    expect((error as VoiceError).message).not.toContain(KEY);
  });

  it("refuses to run without a connection and rejects oversized text", async () => {
    await expect(eleven.synthesize({}, { text: "hi", voiceId: "v" })).rejects.toMatchObject({
      code: "invalid_key",
    });
    await expect(
      eleven.synthesize({ apiKey: KEY }, { text: "x".repeat(5001), voiceId: "v" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("OpenAI-compatible speech provider", () => {
  it("calls OpenAI with PCM output and instructions for expressive models", async () => {
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      bytes: new Uint8Array(24_000 * 2),
      contentType: "audio/pcm",
    }));
    const openai = new OpenAISpeechProvider("openai");
    const result = await openai.synthesize(
      { apiKey: KEY, baseUrl: "https://api.openai.com/v1", fetch },
      {
        text: "Hello there",
        voiceId: "coral",
        settings: { emotion: "calm", delivery: "Slow and warm.", speed: 0.9 },
      },
    );
    expect(requests[0]).toMatchObject({
      url: "https://api.openai.com/v1/audio/speech",
      method: "POST",
      headers: { authorization: `Bearer ${KEY}` },
      body: {
        model: "gpt-4o-mini-tts",
        input: "Hello there",
        voice: "coral",
        response_format: "pcm",
        speed: 0.9,
        instructions: "Speak in a calm tone. Slow and warm.",
      },
    });
    expect(result).toMatchObject({
      durationMs: 1000,
      timingSource: "estimated",
      sampleRate: 24_000,
    });
    expect(result.words).toHaveLength(2);
    expect(await openai.listVoices({})).toHaveLength(OPENAI_VOICES.length);
  });

  it("talks to self-hosted servers: WAV output, discovered voices and models", async () => {
    const wav = wavFromPcm16(new Uint8Array(22_050 * 2), 22_050);
    const { fetch, requests } = fakeFetch((url) =>
      url.endsWith("/audio/voices")
        ? { status: 200, body: { voices: ["af_bella", { id: "am_adam", name: "Adam" }, 42] } }
        : url.endsWith("/models")
          ? { status: 200, body: { data: [{ id: "llama-3" }, { id: "kokoro" }] } }
          : { status: 200, bytes: wav, contentType: "audio/wav" },
    );
    const local = new OpenAISpeechProvider("compatible");
    const ctx = { baseUrl: "http://127.0.0.1:8880/v1", fetch };
    expect(await local.listVoices(ctx)).toEqual([
      { id: "af_bella", name: "af_bella" },
      { id: "am_adam", name: "Adam" },
    ]);
    expect(await local.listModels(ctx)).toEqual([{ id: "kokoro", name: "kokoro" }]);
    const result = await local.synthesize(ctx, {
      text: "Local voice",
      voiceId: "af_bella",
      modelId: "kokoro",
      settings: { emotion: "happy" },
    });
    const speech = requests.find((r) => r.url.endsWith("/audio/speech"))!;
    expect(speech.body).toEqual({
      model: "kokoro",
      input: "Local voice",
      voice: "af_bella",
      response_format: "wav",
    });
    expect(speech.headers.authorization).toBeUndefined(); // keyless local server
    expect(result.durationMs).toBe(1000);
    expect(result.warnings.join(" ")).toMatch(/Emotion isn't supported/);
  });

  it("falls back to standard voices and rejects non-WAV audio", async () => {
    const { fetch } = fakeFetch((url) =>
      url.endsWith("/audio/voices")
        ? { status: 404, body: {} }
        : { status: 200, bytes: new TextEncoder().encode("ID3mp3data"), contentType: "audio/mpeg" },
    );
    const local = new OpenAISpeechProvider("compatible");
    const ctx = { baseUrl: "https://tts.example.com/v1", fetch };
    expect((await local.listVoices(ctx))[0]).toEqual({ id: "alloy", name: "Alloy" });
    await expect(local.synthesize(ctx, { text: "hi", voiceId: "alloy" })).rejects.toMatchObject({
      code: "unsupported",
    });
  });
});

describe("registry and errors", () => {
  it("maps API Hub connections to voice providers", () => {
    expect(getVoiceProvider(null)?.id).toBe("mock");
    expect(getVoiceProvider("elevenlabs")?.id).toBe("elevenlabs");
    expect(getVoiceProvider("openai")?.connectionProvider).toBe("openai");
    expect(getVoiceProvider("openai_compatible")?.connectionProvider).toBe("openai_compatible");
    expect(getVoiceProvider("anthropic")).toBeNull();
    expect(VOICE_PROVIDERS).toHaveLength(5);
  });

  it("classifies retryable errors", () => {
    expect(new VoiceError("rate_limited").retryable).toBe(true);
    expect(new VoiceError("invalid_key").retryable).toBe(false);
    expect(toVoiceError(new ProviderError("unreachable", "x")).code).toBe("unreachable");
    expect(toVoiceError(new Error("boom")).code).toBe("error");
  });
});
