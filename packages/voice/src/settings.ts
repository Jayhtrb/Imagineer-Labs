import { z } from "zod";
import type { VoiceCapabilities } from "./types";

export const EMOTIONS = [
  "neutral",
  "happy",
  "excited",
  "calm",
  "sad",
  "angry",
  "serious",
  "whispering",
] as const;
export type Emotion = (typeof EMOTIONS)[number];

/** Provider-neutral delivery settings. Providers apply what they support and report the rest. */
export const voiceSettingsSchema = z.object({
  /** 0 = expressive/variable, 1 = consistent. */
  stability: z.number().min(0).max(1).optional(),
  /** How closely to match the original voice. */
  similarity: z.number().min(0).max(1).optional(),
  /** Style exaggeration. */
  style: z.number().min(0).max(1).optional(),
  speakerBoost: z.boolean().optional(),
  /** 1 = normal pacing. */
  speed: z.number().min(0.25).max(4).optional(),
  emotion: z.enum(EMOTIONS).optional(),
  /** Free-text direction, e.g. "warm and unhurried, like a documentary". */
  delivery: z.string().trim().max(300).optional(),
  seed: z.number().int().min(0).max(4_294_967_295).optional(),
});

export type VoiceSettings = z.infer<typeof voiceSettingsSchema>;

const LABELS: Record<keyof VoiceSettings, string> = {
  stability: "Stability",
  similarity: "Similarity",
  style: "Style",
  speakerBoost: "Speaker boost",
  speed: "Speed",
  emotion: "Emotion",
  delivery: "Delivery direction",
  seed: "Seed",
};

/**
 * Keeps only settings the provider/model supports, clamps ranges, and explains
 * every change in `warnings` so the UI can tell the user.
 */
export function normalizeSettings(
  caps: VoiceCapabilities,
  input: VoiceSettings = {},
  providerName = "This provider",
): { settings: VoiceSettings; warnings: string[] } {
  const settings: VoiceSettings = {};
  const warnings: string[] = [];
  const drop = (key: keyof VoiceSettings) =>
    warnings.push(`${LABELS[key]} isn't supported by ${providerName} and was ignored.`);

  for (const key of [
    "stability",
    "similarity",
    "style",
    "speakerBoost",
    "seed",
    "delivery",
  ] as const) {
    if (input[key] === undefined) continue;
    const supported =
      key === "stability"
        ? caps.stability
        : key === "similarity"
          ? caps.similarity
          : key === "style"
            ? caps.style
            : key === "speakerBoost"
              ? caps.speakerBoost
              : key === "seed"
                ? caps.seed
                : caps.delivery;
    if (supported) (settings as Record<string, unknown>)[key] = input[key];
    else drop(key);
  }

  if (input.speed !== undefined) {
    if (!caps.speed) drop("speed");
    else {
      const clamped = Math.min(caps.speed.max, Math.max(caps.speed.min, input.speed));
      if (clamped !== input.speed)
        warnings.push(
          `Speed was limited to ${clamped} (supported range ${caps.speed.min}–${caps.speed.max}).`,
        );
      settings.speed = clamped;
    }
  }

  if (input.emotion !== undefined && input.emotion !== "neutral") {
    if (caps.emotion === "none") drop("emotion");
    else settings.emotion = input.emotion;
  }

  return { settings, warnings };
}

export function capabilitySummary(caps: VoiceCapabilities): string[] {
  const list: string[] = [];
  if (caps.multilingual) list.push("multilingual");
  if (caps.emotion !== "none") list.push(`emotion (${caps.emotion})`);
  if (caps.speed) list.push("pacing");
  if (caps.stability) list.push("stability");
  if (caps.timestamps) list.push("word timestamps");
  return list;
}
