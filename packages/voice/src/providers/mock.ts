import { wavFromPcm16 } from "@imagineer/video-core";
import { VoiceError, type VoiceErrorCode } from "../errors";
import { normalizeSettings } from "../settings";
import type {
  SpeechRequest,
  SpeechResult,
  Voice,
  VoiceCapabilities,
  VoiceContext,
  VoiceModel,
  VoicePreview,
  VoiceProvider,
  WordTiming,
} from "../types";

const SAMPLE_RATE = 24_000;

const VOICES: (Voice & { pitch: number })[] = [
  {
    id: "mock-aria",
    name: "Aria (mock)",
    gender: "female",
    accent: "neutral",
    description: "Bright narrator",
    pitch: 220,
  },
  {
    id: "mock-bram",
    name: "Bram (mock)",
    gender: "male",
    accent: "neutral",
    description: "Low, calm narrator",
    pitch: 118,
  },
  {
    id: "mock-cleo",
    name: "Cleo (mock)",
    gender: "female",
    accent: "neutral",
    description: "Energetic character",
    pitch: 262,
  },
  {
    id: "mock-dax",
    name: "Dax (mock)",
    gender: "male",
    accent: "neutral",
    description: "Gravelly character",
    pitch: 98,
  },
];

const EMOTION_PITCH: Record<string, number> = {
  happy: 1.08,
  excited: 1.15,
  calm: 0.95,
  sad: 0.9,
  angry: 1.05,
  serious: 0.97,
  whispering: 1,
};

const CAPABILITIES: VoiceCapabilities = {
  stability: true,
  similarity: false,
  style: false,
  speakerBoost: false,
  speed: { min: 0.5, max: 2 },
  emotion: "simulated",
  delivery: false,
  seed: false,
  languageParameter: true,
  multilingual: true,
  timestamps: true,
  segmentContext: false,
  previews: "synthesize",
  maxCharacters: 5000,
};

/** Test hook: `[[mock:error:rate_limited]]` in the text makes the mock fail with that code. */
const ERROR_HOOK = /\[\[mock:error:([a-z_]+)\]\]/;

/**
 * Offline provider for development and tests. Produces deterministic,
 * speech-like tones (one syllable-shaped tone per word, pauses on punctuation)
 * with exact word timings. Free, instant, and needs no API key.
 */
export class MockVoiceProvider implements VoiceProvider {
  readonly id = "mock" as const;
  readonly name = "Mock voice (offline)";
  readonly connectionProvider = null;
  readonly defaultModelId = "mock-v1";

  capabilities(): VoiceCapabilities {
    return CAPABILITIES;
  }

  async listModels(): Promise<VoiceModel[]> {
    return [{ id: "mock-v1", name: "Mock v1", maxCharacters: CAPABILITIES.maxCharacters }];
  }

  async listVoices(): Promise<Voice[]> {
    return VOICES.map((v) => {
      const { pitch, ...voice } = v;
      void pitch;
      return voice;
    });
  }

  async previewVoice(ctx: VoiceContext, voice: Voice): Promise<VoicePreview> {
    return {
      kind: "audio",
      result: await this.synthesize(ctx, {
        text: `Hello, I'm ${voice.name.replace(/ \(mock\)$/, "")}.`,
        voiceId: voice.id,
      }),
    };
  }

  async synthesize(_ctx: VoiceContext, request: SpeechRequest): Promise<SpeechResult> {
    const hook = ERROR_HOOK.exec(request.text);
    if (hook) throw new VoiceError(hook[1] as VoiceErrorCode);
    const voice = VOICES.find((v) => v.id === request.voiceId);
    if (!voice) throw new VoiceError("voice_not_found");
    if (request.text.length > CAPABILITIES.maxCharacters)
      throw new VoiceError(
        "invalid_request",
        `Text is longer than ${CAPABILITIES.maxCharacters} characters.`,
      );

    const { settings, warnings } = normalizeSettings(CAPABILITIES, request.settings, this.name);
    const speed = settings.speed ?? 1;
    const pitch = voice.pitch * (EMOTION_PITCH[settings.emotion ?? ""] ?? 1);
    const vibrato = 1 - (settings.stability ?? 0.6); // less stable → more wobble
    const whisper = settings.emotion === "whispering";

    const samples: number[] = [];
    const words: WordTiming[] = [];
    const tokens = request.text.trim().split(/\s+/).filter(Boolean);
    const silence = (seconds: number) => {
      for (let i = 0; i < Math.round(seconds * SAMPLE_RATE); i++) samples.push(0);
    };

    silence(0.08);
    tokens.forEach((token, index) => {
      const letters = token.replace(/[^\p{L}\p{N}]/gu, "").length || 1;
      const seconds = (0.11 + 0.055 * letters) / speed;
      const n = Math.round(seconds * SAMPLE_RATE);
      const start = samples.length;
      // Deterministic per-word pitch contour.
      const contour = 1 + 0.06 * Math.sin(index * 1.7 + letters);
      for (let i = 0; i < n; i++) {
        const t = i / SAMPLE_RATE;
        const env = Math.sin((Math.PI * i) / n) ** 0.6;
        const f = pitch * contour * (1 + 0.015 * vibrato * Math.sin(2 * Math.PI * 5.5 * t));
        const phase = 2 * Math.PI * f * t;
        let s = Math.sin(phase) + 0.45 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase);
        if (whisper) s = s * 0.15 + (((i * 1103515245 + 12345) >>> 16) % 2000) / 1000 - 1; // pseudo-noise
        samples.push(0.28 * env * s);
      }
      words.push({
        text: token,
        startMs: Math.round((start / SAMPLE_RATE) * 1000),
        endMs: Math.round((samples.length / SAMPLE_RATE) * 1000),
      });
      silence((/[.!?]$/.test(token) ? 0.32 : /[,;:]$/.test(token) ? 0.18 : 0.06) / speed);
    });
    silence(0.12);

    const pcm = new Uint8Array(samples.length * 2);
    const view = new DataView(pcm.buffer);
    samples.forEach((s, i) => view.setInt16(i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));

    if (request.language && !/^[a-z]{2}$/.test(request.language))
      warnings.push(`Unknown language code "${request.language}".`);

    return {
      audio: wavFromPcm16(pcm, SAMPLE_RATE),
      mimeType: "audio/wav",
      sampleRate: SAMPLE_RATE,
      channels: 1,
      durationMs: Math.round((samples.length / SAMPLE_RATE) * 1000),
      characters: request.text.length,
      words,
      timingSource: "provider",
      appliedSettings: settings,
      warnings,
      modelId: request.modelId ?? this.defaultModelId,
      voiceId: voice.id,
    };
  }
}
