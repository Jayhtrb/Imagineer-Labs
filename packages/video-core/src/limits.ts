/** Hard limits enforced on every composition (also mirrored by DB checks). */
export const LIMITS = {
  minDimension: 16,
  maxWidth: 3840,
  maxHeight: 2160,
  minFps: 1,
  maxFps: 60,
  /** 10 minutes at 60 fps. */
  maxDurationInFrames: 36_000,
  maxScenes: 200,
  maxLayersPerScene: 100,
  maxAudioTracks: 16,
  maxSubtitleCues: 2_000,
  maxKeyframesPerAnimation: 200,
  maxTextLength: 2_000,
  /** Serialized spec size, matching the `video_compositions.spec` DB check. */
  maxSpecBytes: 2_000_000,
} as const;

export const RESOLUTION_PRESETS = [
  { id: "1080p", label: "1080p · 16:9", width: 1920, height: 1080 },
  { id: "720p", label: "720p · 16:9", width: 1280, height: 720 },
  { id: "vertical-1080", label: "Vertical · 9:16", width: 1080, height: 1920 },
  { id: "square-1080", label: "Square · 1:1", width: 1080, height: 1080 },
  { id: "4k", label: "4K · 16:9", width: 3840, height: 2160 },
] as const;

export const FPS_PRESETS = [24, 25, 30, 50, 60] as const;
