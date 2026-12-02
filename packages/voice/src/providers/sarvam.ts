import { joinUrl, ProviderError, requestJson } from "@imagineer/providers";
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
import {
  SARVAM_LANGUAGES,
  SARVAM_MAX_CHARACTERS,
  SARVAM_MODELS,
  SARVAM_V4_FLASH,
  SARVAM_VOICES,
  toSarvamLanguage,
} from "./sarvam-catalog";

export const SARVAM_BASE_URL = "https://api.sarvam.ai";
/** Sarvam's documented default output sample rate (Hz). */
export const SARVAM_DEFAULT_SAMPLE_RATE = 22_050;
/** REST sample rates per the API reference. */
const SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000] as const;
/** Generation can take a while for long lines; matches other voice providers' ceiling. */
const SARVAM_TIMEOUT_MS = 120_000;

export interface SarvamTtsBody {
  text: string;
  language_code: string;
  model: string;
  speaker: string;
  pace?: number;
  pitch?: number;
  loudness?: number;
  temperature?: number;
  speech_sample_rate?: number;
  output_audio_codec: "wav" | "linear16";
}

/**
 * Sarvam AI Bulbul text-to-speech over REST (`POST {base}/text-to-speech`,
 * `api-subscription-key` header). Streaming and WebSocket are intentionally
 * not used: narration takes are generated whole and stored as WAV.
 *
 * Only codecs that convert losslessly to the stored WAV are offered (wav,
 * linear16); compressed codecs (mp3, opus, aac, flac) and telephony codecs
 * would need a decoder the pipeline doesn't have. The REST response carries
 * no word timestamps, so timings use the shared estimate (`"estimated"`).
 */
export class SarvamVoiceProvider implements VoiceProvider {
  readonly id = "sarvam" as const;
  readonly name = "Sarvam AI";
  readonly connectionProvider = "sarvam" as const;
  readonly defaultModelId = SARVAM_V4_FLASH;
  readonly models: readonly VoiceModel[] = SARVAM_MODELS;

  capabilities(): VoiceCapabilities {
    // Both Bulbul models accept the same parameters and ranges.
    return {
      stability: false,
      similarity: false,
      style: false,
      speakerBoost: false,
      speed: { min: 0.5, max: 2 },
      emotion: "none",
      delivery: false,
      seed: false,
      languageParameter: true,
      multilingual: true,
      timestamps: false,
      segmentContext: false,
      previews: "synthesize",
      maxCharacters: SARVAM_MAX_CHARACTERS,
      pitch: { min: -0.5, max: 0.5 },
      loudness: { min: 0.1, max: 2.5 },
      temperature: { min: 0.01, max: 1 },
      sampleRates: SAMPLE_RATES,
      audioCodecs: ["wav", "linear16"],
      languages: SARVAM_LANGUAGES,
    };
  }

  async listModels(): Promise<VoiceModel[]> {
    return [...SARVAM_MODELS];
  }

  /** The documented speakers for one model — never another model's. */
  async listVoices(_ctx: VoiceContext, options: { modelId?: string } = {}): Promise<Voice[]> {
    return [...(SARVAM_VOICES[options.modelId ?? this.defaultModelId] ?? [])];
  }

  async previewVoice(
    ctx: VoiceContext,
    voice: Voice,
    options: { language?: string; modelId?: string } = {},
  ): Promise<VoicePreview> {
    const language = options.language ?? voice.languages?.[0] ?? "en-IN";
    const text =
      language === "hi-IN"
        ? `नमस्ते, मैं ${voice.name.split(" ")[0]} हूँ।`
        : `Hello, this is ${voice.name.split(" ")[0]}.`;
    return {
      kind: "audio",
      result: await this.synthesize(ctx, {
        text,
        voiceId: voice.id,
        modelId: options.modelId ?? modelForSpeaker(voice.id) ?? undefined,
        language,
      }),
    };
  }

  /** Validates and builds the REST body. Throws before any network call. Exported for tests. */
  buildRequest(request: SpeechRequest): {
    body: SarvamTtsBody;
    settings: SpeechResult["appliedSettings"];
    warnings: string[];
  } {
    const modelId = request.modelId ?? this.defaultModelId;
    const voices = SARVAM_VOICES[modelId];
    if (!voices)
      throw new VoiceError("unsupported", `"${modelId}" isn't a supported Sarvam model.`);
    if (!request.text.trim()) throw new VoiceError("invalid_request", "There is no text to speak.");
    if (request.text.length > SARVAM_MAX_CHARACTERS)
      throw new VoiceError(
        "invalid_request",
        `Sarvam accepts up to ${SARVAM_MAX_CHARACTERS.toLocaleString("en-US")} characters per request; shorten or split this segment.`,
      );
    const voice = voices.find((v) => v.id === request.voiceId);
    if (!voice) {
      const other = modelForSpeaker(request.voiceId);
      throw new VoiceError(
        "voice_not_found",
        other
          ? `"${request.voiceId}" is a ${other} voice and can't be used with ${modelId}.`
          : `"${request.voiceId}" isn't a ${modelId} voice.`,
      );
    }
    const languageCode =
      toSarvamLanguage(request.language) ??
      (request.language ? null : (voice.languages?.[0] ?? null));
    if (!languageCode)
      throw new VoiceError(
        "invalid_request",
        request.language
          ? `Sarvam doesn't support the language "${request.language}". Choose one of: ${SARVAM_LANGUAGES.map((l) => l.name).join(", ")}.`
          : "Choose a language for Sarvam.",
      );

    const caps = this.capabilities();
    const { settings, warnings } = normalizeSettings(caps, request.settings, this.name);
    if (!request.language)
      warnings.push(`No language was set; used ${languageCode} from the voice.`);
    const codec = settings.audioCodec ?? "wav";
    const body: SarvamTtsBody = {
      text: request.text,
      language_code: languageCode,
      model: modelId,
      speaker: voice.id,
      output_audio_codec: codec,
    };
    if (settings.speed !== undefined) body.pace = settings.speed;
    if (settings.pitch !== undefined) body.pitch = settings.pitch;
    if (settings.loudness !== undefined) body.loudness = settings.loudness;
    if (settings.temperature !== undefined) body.temperature = settings.temperature;
    if (settings.sampleRate !== undefined) body.speech_sample_rate = settings.sampleRate;
    return { body, settings, warnings };
  }

  async synthesize(ctx: VoiceContext, request: SpeechRequest): Promise<SpeechResult> {
    const { body, settings, warnings } = this.buildRequest(request);
    if (!ctx.apiKey) throw new VoiceError("invalid_key", "This Sarvam connection has no API key.");

    let json: unknown;
    try {
      json = await requestJson<unknown>(
        {
          apiKey: ctx.apiKey,
          baseUrl: ctx.baseUrl ?? SARVAM_BASE_URL,
          fetch: ctx.fetch,
          signal: ctx.signal,
          timeoutMs: ctx.timeoutMs ?? SARVAM_TIMEOUT_MS,
        },
        joinUrl(ctx.baseUrl ?? SARVAM_BASE_URL, "text-to-speech"),
        { method: "POST", headers: { "api-subscription-key": ctx.apiKey }, body },
      );
    } catch (error) {
      throw sarvamError(error);
    }
    const parsed = parseSarvamResponse(json, body);
    const info = parseWav(parsed.audio)!;
    return {
      audio: parsed.audio,
      mimeType: "audio/wav",
      sampleRate: info.sampleRate,
      channels: info.channels,
      durationMs: info.durationMs,
      characters: request.text.length,
      // Sarvam's REST response has no timestamps: estimated, never presented as exact.
      words: estimateWordTimings(request.text, info.durationMs),
      timingSource: "estimated",
      appliedSettings: settings,
      warnings,
      modelId: body.model,
      voiceId: body.speaker,
      providerRequestId: parsed.requestId,
    };
  }
}

/** The model a speaker id belongs to, or null. */
export function modelForSpeaker(voiceId: string): string | null {
  for (const [model, voices] of Object.entries(SARVAM_VOICES))
    if (voices.some((v) => v.id === voiceId)) return model;
  return null;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Normalizes an untrusted Sarvam response into one WAV file. Exported for
 * contract tests. `linear16` is raw 16-bit mono PCM at the requested rate
 * (wrapped in a WAV header); a WAV-wrapped linear16 reply is also accepted.
 */
export function parseSarvamResponse(
  json: unknown,
  body: Pick<SarvamTtsBody, "output_audio_codec" | "speech_sample_rate">,
): { audio: Uint8Array; requestId?: string } {
  const record = json && typeof json === "object" ? (json as Record<string, unknown>) : null;
  const audios = record?.audios;
  if (!Array.isArray(audios) || audios.length === 0)
    throw new VoiceError("error", "Sarvam's response contained no audio.");
  const requestId =
    typeof record?.request_id === "string" && record.request_id.length <= 200
      ? record.request_id
      : undefined;

  const chunks = audios.map((entry) => {
    if (typeof entry !== "string" || entry.length === 0 || !BASE64.test(entry.replace(/\s+/g, "")))
      throw withRequestId(
        new VoiceError("error", "Sarvam returned audio that isn't valid base64."),
        requestId,
      );
    return decodeBase64(entry.replace(/\s+/g, ""));
  });

  const rate = body.speech_sample_rate ?? SARVAM_DEFAULT_SAMPLE_RATE;
  const pcm: Uint8Array[] = [];
  let format: { sampleRate: number; channels: number } | null = null;
  for (const chunk of chunks) {
    const info = parseWav(chunk);
    let data: Uint8Array;
    let chunkFormat: { sampleRate: number; channels: number };
    if (info) {
      if (chunks.length > 1 && info.bitsPerSample !== 16)
        throw withRequestId(
          new VoiceError("unsupported", "Sarvam returned audio parts that can't be joined."),
          requestId,
        );
      data = chunk.subarray(info.dataOffset, info.dataOffset + info.dataBytes);
      chunkFormat = { sampleRate: info.sampleRate, channels: info.channels };
    } else if (body.output_audio_codec === "linear16" && chunk.length % 2 === 0) {
      data = chunk;
      chunkFormat = { sampleRate: rate, channels: 1 };
    } else {
      throw withRequestId(
        new VoiceError("unsupported", "Sarvam didn't return WAV audio for this request."),
        requestId,
      );
    }
    if (
      format &&
      (format.sampleRate !== chunkFormat.sampleRate || format.channels !== chunkFormat.channels)
    )
      throw withRequestId(
        new VoiceError("error", "Sarvam returned audio parts in different formats."),
        requestId,
      );
    format = chunkFormat;
    pcm.push(data);
  }

  // A single WAV reply is stored byte-for-byte; anything else is re-wrapped.
  if (chunks.length === 1 && parseWav(chunks[0]!)) return { audio: chunks[0]!, requestId };
  const total = pcm.reduce((n, c) => n + c.length, 0);
  if (total === 0)
    throw withRequestId(new VoiceError("error", "Sarvam returned empty audio."), requestId);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const c of pcm) joined.set(c, (offset += c.length) - c.length);
  return { audio: wavFromPcm16(joined, format!.sampleRate, format!.channels), requestId };
}

function withRequestId(error: VoiceError, requestId: string | undefined): VoiceError {
  if (requestId) error.providerRequestId = requestId;
  return error;
}

/** Sarvam error body: `{"error":{"message","code","request_id"?},"request_id"?}`. */
function parseErrorBody(detail: string | undefined): { code?: string; requestId?: string } {
  if (!detail) return {};
  try {
    const body = JSON.parse(detail) as {
      error?: { code?: unknown; request_id?: unknown };
      request_id?: unknown;
    };
    const requestId = body.error?.request_id ?? body.request_id;
    return {
      code: typeof body.error?.code === "string" ? body.error.code : undefined,
      requestId: typeof requestId === "string" ? requestId.slice(0, 200) : undefined,
    };
  } catch {
    // Truncated bodies: fall back to pattern matching.
    return {
      code: /"code"\s*:\s*"([a-z_]{1,60})"/.exec(detail)?.[1],
      requestId: /"request_id"\s*:\s*"([^"]{1,200})"/.exec(detail)?.[1],
    };
  }
}

/** Maps transport errors to normalized voice errors using Sarvam's documented codes. */
export function sarvamError(error: unknown): VoiceError {
  if (!(error instanceof ProviderError)) return toVoiceError(error);
  const { code, requestId } = parseErrorBody(error.detail);
  let mapped: VoiceError;
  if (code === "invalid_api_key_error" || code === "authentication_error")
    mapped = new VoiceError("invalid_key", "Sarvam rejected the API key.");
  else if (code === "insufficient_quota_error" || error.httpStatus === 402)
    mapped = new VoiceError("quota_exceeded", "The Sarvam account has no credits left.");
  else if (
    error.httpStatus === 429 ||
    /rate_limit|seat_budget_exhausted|audio_duration_busy/.test(code ?? "")
  )
    mapped = new VoiceError("rate_limited", "Sarvam is rate-limiting requests. Try again shortly.");
  else if (error.httpStatus === 400 && /speaker/i.test(error.detail ?? ""))
    mapped = new VoiceError("voice_not_found", "Sarvam doesn't offer that voice for this model.");
  else if (error.httpStatus === 400 || error.httpStatus === 422 || code === "invalid_request_error")
    mapped = new VoiceError("invalid_request", "Sarvam rejected the request.");
  else mapped = toVoiceError(error);
  return withRequestId(mapped, requestId);
}
