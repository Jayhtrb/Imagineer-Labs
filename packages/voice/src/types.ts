import type { ProviderId } from "@imagineer/providers/catalog";
import type { VoiceSettings } from "./settings";

/**
 * Voice providers. `mock` needs no credentials; the others run on an API Hub
 * connection (`elevenlabs`, `openai`, or `openai_compatible` for self-hosted
 * and local speech servers).
 */
export type VoiceProviderId = "elevenlabs" | "openai_speech" | "sarvam" | "mock";

/** The API Hub provider a voice provider authenticates through (`null` = no credential). */
export type VoiceConnectionProvider = Extract<
  ProviderId,
  "elevenlabs" | "openai" | "openai_compatible" | "sarvam"
> | null;

export interface VoiceContext {
  /** Decrypted key — server-side only. Absent for the mock provider. */
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type EmotionSupport = "tags" | "instructions" | "simulated" | "none";

/** What a provider (and model) supports. UIs use this to show only relevant controls. */
export interface VoiceCapabilities {
  stability: boolean;
  similarity: boolean;
  style: boolean;
  speakerBoost: boolean;
  speed: { min: number; max: number } | null;
  emotion: EmotionSupport;
  /** Free-text delivery direction ("warm, unhurried"). */
  delivery: boolean;
  seed: boolean;
  /** Explicit language parameter (otherwise the language is inferred from the text). */
  languageParameter: boolean;
  multilingual: boolean;
  /** Word timings come from the provider (exact) rather than an estimate. */
  timestamps: boolean;
  /** Context of neighbouring segments improves prosody across segment boundaries. */
  segmentContext: boolean;
  previews: "url" | "synthesize" | "none";
  maxCharacters: number;
  /** Optional provider controls; absent = not supported. */
  pitch?: { min: number; max: number };
  loudness?: { min: number; max: number };
  temperature?: { min: number; max: number };
  /** Output sample rates the provider can be asked for (Hz). */
  sampleRates?: readonly number[];
  /** Output codecs that convert losslessly to the stored WAV. */
  audioCodecs?: readonly string[];
  /**
   * When set, the language is required and must be one of these provider
   * codes (e.g. "hi-IN"); otherwise any ISO code or auto-detect is accepted.
   */
  languages?: readonly VoiceLanguage[];
}

export interface VoiceLanguage {
  code: string;
  name: string;
}

export interface Voice {
  id: string;
  name: string;
  description?: string;
  gender?: string;
  accent?: string;
  age?: string;
  category?: string;
  /** BCP-47-ish codes the voice is verified for, when known. */
  languages?: string[];
  /** Public sample (no credential required to play it). */
  previewUrl?: string;
  /** Delivery style, for providers with persona voices. */
  style?: string;
}

export interface VoiceModel {
  id: string;
  name: string;
  languages?: string[];
  maxCharacters?: number;
}

export interface SpeechRequest {
  text: string;
  voiceId: string;
  modelId?: string;
  /** ISO 639-1 language code, e.g. "en", "fr". */
  language?: string;
  settings?: VoiceSettings;
  /** Neighbouring narration, for providers that use it to keep intonation continuous. */
  previousText?: string;
  nextText?: string;
}

export interface WordTiming {
  text: string;
  startMs: number;
  endMs: number;
}

export interface SpeechResult {
  /** Always a PCM WAV file — exact duration, supported by the renderer and browsers. */
  audio: Uint8Array;
  mimeType: "audio/wav";
  sampleRate: number;
  channels: number;
  durationMs: number;
  /** Billable characters as sent to the provider. */
  characters: number;
  words: WordTiming[];
  timingSource: "provider" | "estimated";
  /** Settings actually applied (after normalisation). */
  appliedSettings: VoiceSettings;
  /** Settings the provider/model could not honour, and other notes. */
  warnings: string[];
  modelId: string;
  voiceId: string;
  /** Provider's id for the request (support/audit), when it returns one. */
  providerRequestId?: string;
}

export type VoicePreview =
  { kind: "url"; url: string } | { kind: "audio"; result: SpeechResult } | { kind: "none" };

/**
 * The contract every voice provider implements. The video editor and render
 * pipeline only see `SpeechResult`s stored as WAV files, so adding a provider
 * never changes them.
 */
export interface VoiceProvider {
  readonly id: VoiceProviderId;
  readonly name: string;
  readonly connectionProvider: VoiceConnectionProvider;
  readonly defaultModelId: string;
  /**
   * Static, selectable model catalogue (no network call). When present the
   * narration UI offers a model choice and lists voices per model.
   */
  readonly models?: readonly VoiceModel[];
  capabilities(modelId?: string): VoiceCapabilities;
  listModels(ctx: VoiceContext): Promise<VoiceModel[]>;
  /** Voices for the connection; providers with per-model voices filter by `modelId`. */
  listVoices(ctx: VoiceContext, options?: { modelId?: string }): Promise<Voice[]>;
  synthesize(ctx: VoiceContext, request: SpeechRequest): Promise<SpeechResult>;
  previewVoice(
    ctx: VoiceContext,
    voice: Voice,
    options?: { language?: string; modelId?: string },
  ): Promise<VoicePreview>;
}
