/** Platform presets: canvas, duration range, hook window and safe areas for on-screen UI. */
export const PLATFORM_IDS = [
  "youtube",
  "youtube_shorts",
  "tiktok",
  "instagram_reels",
  "instagram_feed",
  "linkedin",
  "x",
  "custom",
] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];

export const ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:5"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export interface PlatformPreset {
  id: PlatformId;
  name: string;
  aspect: AspectRatio;
  fps: number;
  minSeconds: number;
  maxSeconds: number;
  defaultSeconds: number;
  /** Seconds the hook has to land. */
  hookSeconds: number;
  /** Fractions of the height reserved for platform UI (top / bottom). */
  safeArea: { top: number; bottom: number };
  pacing: "fast" | "medium" | "relaxed";
  guidance: string;
}

export const PLATFORM_PRESETS: Record<PlatformId, PlatformPreset> = {
  youtube: {
    id: "youtube",
    name: "YouTube",
    aspect: "16:9",
    fps: 30,
    minSeconds: 30,
    maxSeconds: 600,
    defaultSeconds: 90,
    hookSeconds: 8,
    safeArea: { top: 0.06, bottom: 0.1 },
    pacing: "medium",
    guidance: "Hook in the first 8 seconds, then deliver depth; chapters welcome.",
  },
  youtube_shorts: {
    id: "youtube_shorts",
    name: "YouTube Shorts",
    aspect: "9:16",
    fps: 30,
    minSeconds: 10,
    maxSeconds: 60,
    defaultSeconds: 30,
    hookSeconds: 2,
    safeArea: { top: 0.1, bottom: 0.2 },
    pacing: "fast",
    guidance: "Vertical, punchy, loopable; land the hook in 2 seconds.",
  },
  tiktok: {
    id: "tiktok",
    name: "TikTok",
    aspect: "9:16",
    fps: 30,
    minSeconds: 10,
    maxSeconds: 180,
    defaultSeconds: 30,
    hookSeconds: 2,
    safeArea: { top: 0.1, bottom: 0.22 },
    pacing: "fast",
    guidance: "Native, energetic, text on screen; strong pattern interrupt up front.",
  },
  instagram_reels: {
    id: "instagram_reels",
    name: "Instagram Reels",
    aspect: "9:16",
    fps: 30,
    minSeconds: 10,
    maxSeconds: 90,
    defaultSeconds: 30,
    hookSeconds: 3,
    safeArea: { top: 0.1, bottom: 0.22 },
    pacing: "fast",
    guidance: "Aesthetic and fast; captions on screen; keep text above the bottom UI.",
  },
  instagram_feed: {
    id: "instagram_feed",
    name: "Instagram feed",
    aspect: "4:5",
    fps: 30,
    minSeconds: 5,
    maxSeconds: 60,
    defaultSeconds: 20,
    hookSeconds: 3,
    safeArea: { top: 0.05, bottom: 0.08 },
    pacing: "medium",
    guidance: "Portrait feed video; works muted, so on-screen text carries the story.",
  },
  linkedin: {
    id: "linkedin",
    name: "LinkedIn",
    aspect: "1:1",
    fps: 30,
    minSeconds: 15,
    maxSeconds: 180,
    defaultSeconds: 45,
    hookSeconds: 4,
    safeArea: { top: 0.05, bottom: 0.08 },
    pacing: "relaxed",
    guidance: "Professional and insight-led; most viewers watch muted.",
  },
  x: {
    id: "x",
    name: "X (Twitter)",
    aspect: "16:9",
    fps: 30,
    minSeconds: 5,
    maxSeconds: 140,
    defaultSeconds: 30,
    hookSeconds: 3,
    safeArea: { top: 0.05, bottom: 0.08 },
    pacing: "fast",
    guidance: "Short, opinionated, readable without sound.",
  },
  custom: {
    id: "custom",
    name: "Custom",
    aspect: "16:9",
    fps: 30,
    minSeconds: 5,
    maxSeconds: 600,
    defaultSeconds: 60,
    hookSeconds: 5,
    safeArea: { top: 0.05, bottom: 0.08 },
    pacing: "medium",
    guidance: "No platform constraints.",
  },
};

export const ASPECT_DIMENSIONS: Record<AspectRatio, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

/** Output format for a platform, optionally overriding the aspect ratio and resolution scale. */
export function resolveFormat(platform: PlatformId, aspect?: AspectRatio, scale = 1) {
  const preset = PLATFORM_PRESETS[platform];
  const a = aspect ?? preset.aspect;
  const base = ASPECT_DIMENSIONS[a];
  const even = (n: number) => Math.max(16, Math.round((n * scale) / 2) * 2);
  return { aspect: a, width: even(base.width), height: even(base.height), fps: preset.fps, preset };
}
