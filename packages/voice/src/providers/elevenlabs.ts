import { joinUrl, requestJson } from "@imagineer/providers";
import { parseWav, wavFromPcm16 } from "@imagineer/video-core";
import { toVoiceError, VoiceError } from "../errors";
import { normalizeSettings } from "../settings";
import { wordsFromCharacterAlignment } from "../timing";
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

export const ELEVENLABS_BASE_URL = "https://api.elevenlabs.io";
/** 24 kHz 16-bit PCM is available on all ElevenLabs plans (44.1 kHz PCM needs Pro). */
export const ELEVENLABS_OUTPUT_FORMAT = "pcm_24000";
const SAMPLE_RATE = 24_000;
const MAX_VOICE_PAGES = 10;

/** Models that accept an explicit `language_code`. Others infer the language from the text. */
const LANGUAGE_CODE_MODELS = new Set(["eleven_turbo_v2_5", "eleven_flash_v2_5", "eleven_v3"]);
const V3_MODELS = new Set(["eleven_v3"]);

interface ElevenLabsVoice {
  voice_id?: unknown;
  name?: unknown;
  category?: unknown;
  description?: unknown;
  preview_url?: unknown;
  labels?: Record<string, unknown>;
  verified_languages?: { language?: unknown }[];
}

interface ElevenLabsTimestampResponse {
  audio_base64?: unknown;
  alignment?: {
    characters?: unknown;
    character_start_times_seconds?: unknown;
    character_end_times_seconds?: unknown;
  } | null;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * ElevenLabs text-to-speech. Uses the documented REST API with the
 * `xi-api-key` header; requests the `with-timestamps` endpoint so every
 * generation carries exact word timings for subtitle and timeline sync.
 */
export class ElevenLabsVoiceProvider implements VoiceProvider {
  readonly id = "elevenlabs" as const;
  readonly name = "ElevenLabs";
  readonly connectionProvider = "elevenlabs" as const;
  readonly defaultModelId = "eleven_multilingual_v2";

  capabilities(modelId = this.defaultModelId): VoiceCapabilities {
    const v3 = V3_MODELS.has(modelId);
    return {
      stability: true,
      similarity: !v3,
      style: !v3,
      speakerBoost: !v3,
      speed: v3 ? null : { min: 0.7, max: 1.2 },
      emotion: v3 ? "tags" : "none",
      delivery: false,
      seed: true,
      languageParameter: LANGUAGE_CODE_MODELS.has(modelId),
      multilingual: modelId !== "eleven_monolingual_v1",
      timestamps: true,
      segmentContext: !v3,
      previews: "url",
      maxCharacters: v3 ? 3000 : 5000,
    };
  }

  private base(ctx: VoiceContext): string {
    // API Hub stores ".../v1"; this adapter addresses both v1 and v2 endpoints.
    return (ctx.baseUrl ?? ELEVENLABS_BASE_URL).replace(/\/v1\/?$/, "");
  }

  private headers(ctx: VoiceContext): Record<string, string> {
    if (!ctx.apiKey) throw new VoiceError("invalid_key", "An ElevenLabs connection is required.");
    return { "xi-api-key": ctx.apiKey };
  }

  async listModels(ctx: VoiceContext): Promise<VoiceModel[]> {
    try {
      const body = await requestJson<unknown[]>(
        {
          apiKey: ctx.apiKey ?? "",
          baseUrl: this.base(ctx),
          fetch: ctx.fetch,
          signal: ctx.signal,
          timeoutMs: ctx.timeoutMs,
        },
        joinUrl(this.base(ctx), "v1/models"),
        { headers: this.headers(ctx) },
      );
      return (Array.isArray(body) ? body : []).flatMap((raw) => {
        const m = raw as Record<string, unknown>;
        if (typeof m.model_id !== "string" || m.can_do_text_to_speech === false) return [];
        const languages = Array.isArray(m.languages)
          ? (m.languages as { language_id?: unknown }[])
              .map((l) => str(l.language_id))
              .filter((l): l is string => Boolean(l))
          : undefined;
        return [{ id: m.model_id, name: str(m.name) ?? m.model_id, languages }];
      });
    } catch (error) {
      throw toVoiceError(error);
    }
  }

  async listVoices(ctx: VoiceContext): Promise<Voice[]> {
    const voices: Voice[] = [];
    let token: string | undefined;
    try {
      for (let page = 0; page < MAX_VOICE_PAGES; page++) {
        const query = new URLSearchParams({ page_size: "100" });
        if (token) query.set("next_page_token", token);
        const body: {
          voices?: ElevenLabsVoice[];
          has_more?: boolean;
          next_page_token?: string | null;
        } = await requestJson(
          {
            apiKey: ctx.apiKey ?? "",
            baseUrl: this.base(ctx),
            fetch: ctx.fetch,
            signal: ctx.signal,
            timeoutMs: ctx.timeoutMs,
          },
          `${joinUrl(this.base(ctx), "v2/voices")}?${query}`,
          { headers: this.headers(ctx) },
        );
        for (const v of body.voices ?? []) {
          const id = str(v.voice_id);
          if (!id) continue;
          const languages = (v.verified_languages ?? [])
            .map((l) => str(l.language))
            .filter((l): l is string => Boolean(l));
          voices.push({
            id,
            name: str(v.name) ?? id,
            description: str(v.description) ?? str(v.labels?.description),
            gender: str(v.labels?.gender),
            accent: str(v.labels?.accent),
            age: str(v.labels?.age),
            category: str(v.category),
            languages: languages.length ? [...new Set(languages)] : undefined,
            previewUrl: str(v.preview_url),
          });
        }
        if (!body.has_more || !body.next_page_token) break;
        token = body.next_page_token;
      }
      return voices;
    } catch (error) {
      throw toVoiceError(error);
    }
  }

  async previewVoice(_ctx: VoiceContext, voice: Voice): Promise<VoicePreview> {
    // Library samples are free to play; synthesizing a preview would spend characters.
    return voice.previewUrl ? { kind: "url", url: voice.previewUrl } : { kind: "none" };
  }

  async synthesize(ctx: VoiceContext, request: SpeechRequest): Promise<SpeechResult> {
    const modelId = request.modelId ?? this.defaultModelId;
    const caps = this.capabilities(modelId);
    if (!request.text.trim()) throw new VoiceError("invalid_request", "There is no text to speak.");
    if (request.text.length > caps.maxCharacters) {
      throw new VoiceError(
        "invalid_request",
        `Text is longer than ${caps.maxCharacters} characters for this model.`,
      );
    }
    const { settings, warnings } = normalizeSettings(
      caps,
      request.settings,
      `ElevenLabs (${modelId})`,
    );

    let text = request.text;
    if (settings.emotion && caps.emotion === "tags") text = `[${settings.emotion}] ${text}`;
    if (V3_MODELS.has(modelId) && settings.stability !== undefined) {
      // v3 accepts only 0 (creative), 0.5 (natural) and 1 (robust).
      const snapped = [0, 0.5, 1].reduce((a, b) =>
        Math.abs(b - settings.stability!) < Math.abs(a - settings.stability!) ? b : a,
      );
      if (snapped !== settings.stability)
        warnings.push(`Stability was rounded to ${snapped} for ${modelId}.`);
      settings.stability = snapped;
    }

    const voiceSettings: Record<string, unknown> = {};
    if (settings.stability !== undefined) voiceSettings.stability = settings.stability;
    if (settings.similarity !== undefined) voiceSettings.similarity_boost = settings.similarity;
    if (settings.style !== undefined) voiceSettings.style = settings.style;
    if (settings.speakerBoost !== undefined)
      voiceSettings.use_speaker_boost = settings.speakerBoost;
    if (settings.speed !== undefined) voiceSettings.speed = settings.speed;

    const body: Record<string, unknown> = { text, model_id: modelId };
    if (Object.keys(voiceSettings).length) body.voice_settings = voiceSettings;
    if (settings.seed !== undefined) body.seed = settings.seed;
    if (request.language) {
      if (caps.languageParameter) body.language_code = request.language;
      else
        warnings.push(
          `${modelId} detects the language from the text; the language setting was not sent.`,
        );
    }
    if (caps.segmentContext) {
      if (request.previousText) body.previous_text = request.previousText.slice(-1000);
      if (request.nextText) body.next_text = request.nextText.slice(0, 1000);
    }

    let response: ElevenLabsTimestampResponse;
    try {
      response = await requestJson<ElevenLabsTimestampResponse>(
        {
          apiKey: ctx.apiKey ?? "",
          baseUrl: this.base(ctx),
          fetch: ctx.fetch,
          signal: ctx.signal,
          timeoutMs: ctx.timeoutMs ?? 120_000,
        },
        `${joinUrl(this.base(ctx), `v1/text-to-speech/${encodeURIComponent(request.voiceId)}/with-timestamps`)}?output_format=${ELEVENLABS_OUTPUT_FORMAT}`,
        { method: "POST", headers: this.headers(ctx), body },
      );
    } catch (error) {
      throw toVoiceError(error);
    }

    if (typeof response.audio_base64 !== "string" || !response.audio_base64) {
      throw new VoiceError("error", "ElevenLabs returned no audio.");
    }
    const pcm = decodeBase64(response.audio_base64);
    const audio = wavFromPcm16(pcm, SAMPLE_RATE);
    const info = parseWav(audio)!;

    const a = response.alignment;
    const words =
      a &&
      Array.isArray(a.characters) &&
      Array.isArray(a.character_start_times_seconds) &&
      Array.isArray(a.character_end_times_seconds)
        ? wordsFromCharacterAlignment(
            a.characters as string[],
            a.character_start_times_seconds as number[],
            a.character_end_times_seconds as number[],
          )
        : [];

    return {
      audio,
      mimeType: "audio/wav",
      sampleRate: SAMPLE_RATE,
      channels: 1,
      durationMs: info.durationMs,
      characters: text.length,
      words,
      timingSource: "provider",
      appliedSettings: settings,
      warnings,
      modelId,
      voiceId: request.voiceId,
    };
  }
}
