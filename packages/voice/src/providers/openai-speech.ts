import { joinUrl, ProviderError, requestBytes, requestJson } from "@imagineer/providers";
import { parseWav, wavFromPcm16 } from "@imagineer/video-core";
import { toVoiceError, VoiceError } from "../errors";
import { normalizeSettings } from "../settings";
import { estimateWordTimings } from "../timing";
import type {
  SpeechRequest,
  SpeechResult,
  Voice,
  VoiceCapabilities,
  VoiceContext,
  VoiceModel,
  VoicePreview,
  VoiceProvider,
} from "../types";

/** OpenAI's built-in voices — also the conventional names many compatible servers accept. */
export const OPENAI_VOICES = [
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "fable",
  "nova",
  "onyx",
  "sage",
  "shimmer",
  "verse",
];
const OPENAI_MODELS: VoiceModel[] = [
  { id: "gpt-4o-mini-tts", name: "GPT-4o mini TTS", maxCharacters: 4096 },
  { id: "tts-1", name: "TTS-1", maxCharacters: 4096 },
  { id: "tts-1-hd", name: "TTS-1 HD", maxCharacters: 4096 },
];
/** Models that accept free-text `instructions` for tone, emotion and pacing. */
const INSTRUCTION_MODELS = new Set(["gpt-4o-mini-tts"]);
const OPENAI_PCM_RATE = 24_000;

export type OpenAISpeechFlavor = "openai" | "compatible";

/**
 * `POST {baseUrl}/audio/speech` — OpenAI's speech API and the de-facto
 * standard implemented by self-hosted servers (e.g. Kokoro-FastAPI, LocalAI,
 * openedai-speech). Self-hosted/local models plug in as an API Hub
 * "Custom endpoint" connection; no code changes are needed.
 */
export class OpenAISpeechProvider implements VoiceProvider {
  readonly id = "openai_speech" as const;
  readonly name: string;
  readonly connectionProvider: "openai" | "openai_compatible";
  readonly defaultModelId: string;

  constructor(private readonly flavor: OpenAISpeechFlavor) {
    this.name = flavor === "openai" ? "OpenAI speech" : "OpenAI-compatible speech server";
    this.connectionProvider = flavor === "openai" ? "openai" : "openai_compatible";
    this.defaultModelId = flavor === "openai" ? "gpt-4o-mini-tts" : "tts-1";
  }

  capabilities(modelId = this.defaultModelId): VoiceCapabilities {
    const instructions = INSTRUCTION_MODELS.has(modelId);
    return {
      stability: false,
      similarity: false,
      style: false,
      speakerBoost: false,
      speed: { min: 0.25, max: 4 },
      emotion: instructions ? "instructions" : "none",
      delivery: instructions,
      seed: false,
      languageParameter: false,
      multilingual: true,
      timestamps: false,
      segmentContext: false,
      previews: "synthesize",
      maxCharacters: 4096,
    };
  }

  private ctx(ctx: VoiceContext) {
    if (!ctx.baseUrl)
      throw new VoiceError("invalid_request", "This connection has no endpoint URL.");
    return {
      apiKey: ctx.apiKey ?? "",
      baseUrl: ctx.baseUrl,
      fetch: ctx.fetch,
      signal: ctx.signal,
      timeoutMs: ctx.timeoutMs,
    };
  }

  private headers(ctx: VoiceContext): Record<string, string> {
    return ctx.apiKey ? { authorization: `Bearer ${ctx.apiKey}` } : {};
  }

  async listModels(ctx: VoiceContext): Promise<VoiceModel[]> {
    if (this.flavor === "openai") return OPENAI_MODELS;
    // Compatible servers list everything (LLMs too); keep ids that look like speech models.
    try {
      const body = await requestJson<{ data?: { id?: unknown }[] }>(
        this.ctx(ctx),
        joinUrl(ctx.baseUrl!, "models"),
        { headers: this.headers(ctx) },
      );
      const ids = (body.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string");
      const speech = ids.filter((id) =>
        /tts|speech|kokoro|piper|xtts|voice|bark|parler|orpheus|f5/i.test(id),
      );
      return (speech.length ? speech : [this.defaultModelId]).map((id) => ({ id, name: id }));
    } catch {
      return [{ id: this.defaultModelId, name: this.defaultModelId }];
    }
  }

  async listVoices(ctx: VoiceContext): Promise<Voice[]> {
    const fallback = OPENAI_VOICES.map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) }));
    if (this.flavor === "openai") return fallback;
    try {
      // Non-standard but common (e.g. Kokoro-FastAPI): {"voices": ["af_bella", ...]} or [{id,name}].
      const body = await requestJson<{ voices?: unknown[] }>(
        this.ctx(ctx),
        joinUrl(ctx.baseUrl!, "audio/voices"),
        { headers: this.headers(ctx) },
      );
      const voices = (body.voices ?? []).flatMap((v): Voice[] => {
        if (typeof v === "string") return [{ id: v, name: v }];
        if (v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string") {
          const o = v as { id: string; name?: unknown };
          return [{ id: o.id, name: typeof o.name === "string" ? o.name : o.id }];
        }
        return [];
      });
      return voices.length ? voices : fallback;
    } catch (error) {
      if (error instanceof ProviderError && error.status === "invalid_key")
        throw toVoiceError(error);
      return fallback;
    }
  }

  async previewVoice(
    ctx: VoiceContext,
    voice: Voice,
    options: { modelId?: string } = {},
  ): Promise<VoicePreview> {
    return {
      kind: "audio",
      result: await this.synthesize(ctx, {
        text: `Hello, this is ${voice.name}.`,
        voiceId: voice.id,
        modelId: options.modelId,
      }),
    };
  }

  async synthesize(ctx: VoiceContext, request: SpeechRequest): Promise<SpeechResult> {
    const modelId = request.modelId ?? this.defaultModelId;
    const caps = this.capabilities(modelId);
    if (!request.text.trim()) throw new VoiceError("invalid_request", "There is no text to speak.");
    if (request.text.length > caps.maxCharacters) {
      throw new VoiceError(
        "invalid_request",
        `Text is longer than ${caps.maxCharacters} characters for this provider.`,
      );
    }
    const { settings, warnings } = normalizeSettings(caps, request.settings, this.name);
    if (request.language)
      warnings.push("The language is detected from the text; no language parameter is sent.");

    const body: Record<string, unknown> = {
      model: modelId,
      input: request.text,
      voice: request.voiceId,
      response_format: this.flavor === "openai" ? "pcm" : "wav",
    };
    if (settings.speed !== undefined) body.speed = settings.speed;
    const instructions = [
      settings.emotion ? `Speak in a ${settings.emotion} tone.` : "",
      settings.delivery ?? "",
    ]
      .join(" ")
      .trim();
    if (instructions) body.instructions = instructions;

    let bytes: Uint8Array;
    try {
      ({ bytes } = await requestBytes(this.ctx(ctx), joinUrl(ctx.baseUrl!, "audio/speech"), {
        method: "POST",
        headers: { ...this.headers(ctx), accept: "audio/*" },
        body,
      }));
    } catch (error) {
      throw toVoiceError(error);
    }

    const audio = this.flavor === "openai" ? wavFromPcm16(bytes, OPENAI_PCM_RATE) : bytes;
    const info = parseWav(audio);
    if (!info) {
      throw new VoiceError(
        "unsupported",
        'The speech endpoint did not return WAV audio. Configure it to support response_format "wav".',
      );
    }

    return {
      audio,
      mimeType: "audio/wav",
      sampleRate: info.sampleRate,
      channels: info.channels,
      durationMs: info.durationMs,
      characters: request.text.length,
      words: estimateWordTimings(request.text, info.durationMs),
      timingSource: "estimated",
      appliedSettings: settings,
      warnings,
      modelId,
      voiceId: request.voiceId,
    };
  }
}
