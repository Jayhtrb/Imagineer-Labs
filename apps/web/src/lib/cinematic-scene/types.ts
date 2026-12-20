import { z } from "zod";

/**
 * Cinematic Scene Studio — shared spec, template and quality vocabulary.
 *
 * A cinematic scene is a structured, validated specification; the engine
 * (`engine.ts`) compiles it into a self-contained browser scene using the
 * existing Browser Studio builder, vendored Three.js and the existing browser
 * renderer. Nothing here calls a provider or touches the database.
 */

export const CINEMATIC_SCENE_KIND = "cinematic-scene";
export const CINEMATIC_ENGINE_ID = "three-cinematic";
export const CINEMATIC_BUCKET = "browser-renders";
export const CINEMATIC_REFERENCE_BUCKET = "assets";

export const CINEMATIC_TEMPLATE_IDS = [
  "cloud-sea",
  "golden-plains",
  "neon-horizon",
  "aurora-peaks",
] as const;
export type CinematicTemplateId = (typeof CINEMATIC_TEMPLATE_IDS)[number];

export interface CinematicTemplateInfo {
  id: CinematicTemplateId;
  name: string;
  tagline: string;
  description: string;
  /** Suggested mood when the template is used on its own. */
  mood: CinematicMood;
  /** Hero accent colour used as the default look accent. */
  accentColor: string;
  /** Palette hint for the UI card. */
  swatch: [string, string, string];
  /** What the reference image / prompt should describe for this template. */
  bestFor: string;
  defaultTitle: string;
  defaultSubtitle: string;
}

export const CINEMATIC_TEMPLATES: readonly CinematicTemplateInfo[] = [
  {
    id: "cloud-sea",
    name: "Silent Harbor",
    tagline: "Night station above a cloud sea",
    description:
      "A dormant station hangs over a rolling sea of clouds. Engine beams scatter through the mist, a ringed planet hangs in the sky and slow pushes across the deck reveal the scale. Cool blue night with warm practical lights.",
    mood: "night",
    accentColor: "#ffb27a",
    swatch: ["#0b1730", "#324a78", "#ffb27a"],
    bestFor: "night, clouds, space station, aerial, sci-fi, solitary, scale, blue hour",
    defaultTitle: "The Quiet Above",
    defaultSubtitle: "A station at the edge of the weather.",
  },
  {
    id: "golden-plains",
    name: "Golden Frontier",
    tagline: "Golden-hour ridge and distant tower",
    description:
      "A low sun skims a wide plain of ridges and grass while a weathered hero tower stands in the haze. Dust drifts through warm light, birds cross the sky and the camera cranes and tracks across the landscape.",
    mood: "golden",
    accentColor: "#ffb257",
    swatch: ["#2b2f5c", "#f39a55", "#ffe1a6"],
    bestFor:
      "golden hour, landscape, towers, temples, monuments, desert, adventure, sunrise, open world",
    defaultTitle: "The Long Way Home",
    defaultSubtitle: "Every horizon keeps a promise.",
  },
  {
    id: "neon-horizon",
    name: "Neon Horizon",
    tagline: "Dusk skyline with a glowing portal",
    description:
      "A near-future city rises under a violet dusk. Neon windows climb the towers, a ring portal hangs at the end of the avenue and a wet grid reflects the last glow. Camera pushes, orbits and tracks through the scene.",
    mood: "dusk",
    accentColor: "#5ee7ff",
    swatch: ["#0a0b24", "#7b3ff2", "#5ee7ff"],
    bestFor:
      "cyberpunk, city, night, neon, future, portal, tech, product reveal, synthwave, architecture",
    defaultTitle: "After the Last Signal",
    defaultSubtitle: "The city never really sleeps.",
  },
  {
    id: "aurora-peaks",
    name: "Aurora Ridgeline",
    tagline: "Aurora over snow peaks and still water",
    description:
      "Curtains of green and violet aurora move above snow-covered peaks and a glassy lake. A lone beacon on the ridge and drifting ice particles catch the light while the camera glides low and tilts up into the sky.",
    mood: "night",
    accentColor: "#7dffb2",
    swatch: ["#050b1a", "#136b6b", "#7dffb2"],
    bestFor: "aurora, mountains, snow, lake, reflection, night, nature, calm, wonder, cold, stars",
    defaultTitle: "Where the Sky Breathes",
    defaultSubtitle: "Above the cold, the light remembers.",
  },
];

const TEMPLATE_BY_ID = new Map(CINEMATIC_TEMPLATES.map((template) => [template.id, template]));

export function getCinematicTemplate(
  id: string | null | undefined,
): CinematicTemplateInfo | undefined {
  return id ? TEMPLATE_BY_ID.get(id as CinematicTemplateId) : undefined;
}

export const CINEMATIC_CAMERA_PRESETS = [
  { id: "push-in", label: "Push in", description: "Slow dolly toward the subject." },
  { id: "pull-back", label: "Pull back", description: "Dolly out to reveal scale." },
  { id: "orbit", label: "Orbit", description: "Arc around the subject." },
  { id: "crane-up", label: "Crane up", description: "Rise while looking down." },
  { id: "crane-down", label: "Crane down", description: "Descend into the scene." },
  { id: "track-left", label: "Track left", description: "Lateral glide to the left." },
  { id: "track-right", label: "Track right", description: "Lateral glide to the right." },
  { id: "drone-forward", label: "Fly forward", description: "Low, fast travel into the world." },
  { id: "tilt-up", label: "Tilt up", description: "Keep position and look toward the sky." },
  { id: "static", label: "Locked off", description: "Near-still frame with a faint breath." },
] as const;
export type CinematicCameraPresetId = (typeof CINEMATIC_CAMERA_PRESETS)[number]["id"];
export const CINEMATIC_CAMERA_PRESET_IDS = CINEMATIC_CAMERA_PRESETS.map((preset) => preset.id) as [
  CinematicCameraPresetId,
  ...CinematicCameraPresetId[],
];

export const CINEMATIC_MOODS = ["signature", "dawn", "golden", "dusk", "night", "storm"] as const;
export type CinematicMood = (typeof CINEMATIC_MOODS)[number];
export const CINEMATIC_MOOD_LABELS: Record<CinematicMood, string> = {
  signature: "Template signature",
  dawn: "Dawn",
  golden: "Golden hour",
  dusk: "Dusk",
  night: "Night",
  storm: "Storm",
};

export const CINEMATIC_ORIENTATIONS = ["landscape", "portrait"] as const;
export type CinematicOrientation = (typeof CINEMATIC_ORIENTATIONS)[number];
export const CINEMATIC_ORIENTATION_LABELS: Record<CinematicOrientation, string> = {
  landscape: "Landscape 16:9",
  portrait: "Portrait 9:16",
};

export const CINEMATIC_QUALITIES = ["preview", "standard", "cinematic"] as const;
export type CinematicQuality = (typeof CINEMATIC_QUALITIES)[number];

export interface CinematicQualityPreset {
  id: CinematicQuality;
  label: string;
  description: string;
  /** Landscape and portrait output sizes (even numbers for H.264 yuv420p). */
  landscape: { width: number; height: number };
  portrait: { width: number; height: number };
  fps: number;
  /** Internal supersampling factor (rendered at N× output per axis, CSS downscaled). */
  renderScale: number;
  /** Resource guard: maximum scene duration accepted for this quality. */
  maxDurationSeconds: number;
  /** Scene effect budget hint consumed by the runtime. */
  effects: "light" | "standard" | "high";
}

/**
 * Three render qualities. Preview is a fast low-resolution look pass; Standard
 * is the 1080p production render; Cinematic keeps 1080p output but renders at
 * 1.5× and spends more on atmospheric and film effects.
 *
 * Max durations are measured resource guards for the shared, software-WebGL
 * CPU browser worker (the browser worker's hard job timeout is 30 minutes):
 * Preview 12s, Standard 6s (a 4s 1080p cloud-sea test took ~11 minutes),
 * Cinematic 4s. They keep a single job from occupying the queue indefinitely.
 * Preview always accepts the full 12s scene length for look development.
 */
export const CINEMATIC_QUALITY_PRESETS: Record<CinematicQuality, CinematicQualityPreset> = {
  preview: {
    id: "preview",
    label: "Preview",
    description: "Fast, low-resolution look pass — best for checking camera and mood.",
    landscape: { width: 640, height: 360 },
    portrait: { width: 360, height: 640 },
    fps: 24,
    renderScale: 1,
    maxDurationSeconds: 12,
    effects: "light",
  },
  standard: {
    id: "standard",
    label: "Standard",
    description: "1080p production render at 30 fps with the full cinematic look.",
    landscape: { width: 1920, height: 1080 },
    portrait: { width: 1080, height: 1920 },
    fps: 30,
    renderScale: 1,
    maxDurationSeconds: 6,
    effects: "standard",
  },
  cinematic: {
    id: "cinematic",
    label: "Cinematic",
    description:
      "1080p output rendered at 1.5× with denser atmosphere, heavier grain and extra film treatment. Slower; keep shots short.",
    landscape: { width: 1920, height: 1080 },
    portrait: { width: 1080, height: 1920 },
    fps: 30,
    renderScale: 1.5,
    maxDurationSeconds: 4,
    effects: "high",
  },
};

export const CINEMATIC_LIMITS = {
  minDurationSeconds: 4,
  maxDurationSeconds: 12,
  minShots: 1,
  maxShots: 4,
  minShotSeconds: 2,
  maxShotSeconds: 10,
} as const;

/** Output and internal render size for a quality/orientation pair. */
export function cinematicRenderSize(quality: CinematicQuality, orientation: CinematicOrientation) {
  const preset = CINEMATIC_QUALITY_PRESETS[quality];
  const out = orientation === "portrait" ? preset.portrait : preset.landscape;
  return {
    width: out.width,
    height: out.height,
    fps: preset.fps,
    renderScale: preset.renderScale,
    renderWidth: Math.round(out.width * preset.renderScale),
    renderHeight: Math.round(out.height * preset.renderScale),
  };
}

/** Hydrated preview requires a small output size; keep the preview preset resolution. */
export function cinematicPreviewSize(orientation: CinematicOrientation) {
  return cinematicRenderSize("preview", orientation);
}

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Use a 6-digit hex colour like #ffb27a.");

const bounded = (min: number, max: number, label: string) =>
  z
    .number()
    .finite()
    .min(min, `${label} must be at least ${min}.`)
    .max(max, `${label} must be at most ${max}.`);

export const cinematicKeyframeSchema = z.object({
  at: bounded(0, 1, "Keyframe position"),
  position: z.tuple([bounded(-120, 120, "x"), bounded(-20, 160, "y"), bounded(-180, 180, "z")]),
  lookAt: z.tuple([bounded(-120, 120, "x"), bounded(-40, 160, "y"), bounded(-180, 180, "z")]),
  fov: bounded(20, 75, "FOV").optional(),
});

export const cinematicShotSchema = z.object({
  durationSeconds: z
    .number()
    .int("Shot duration must be whole seconds.")
    .min(CINEMATIC_LIMITS.minShotSeconds)
    .max(CINEMATIC_LIMITS.maxShotSeconds),
  cameraPreset: z.enum(CINEMATIC_CAMERA_PRESET_IDS),
  cameraIntensity: z.number().min(0.4, "Camera intensity must be 0.4–1.6.").max(1.6).default(1),
  fov: z.number().min(24).max(65).optional(),
  /** Transition INTO this shot; the first shot always fades in from black. */
  transition: z.enum(["fade", "cut"]).default("fade"),
  /** Optional explicit camera path; validated keyframes replace the preset. */
  keyframes: z.array(cinematicKeyframeSchema).min(2).max(5).optional(),
});

export const cinematicLookSchema = z.object({
  mood: z.enum(CINEMATIC_MOODS).default("signature"),
  accentColor: hexColor.default("#ffb27a"),
  exposure: z.number().min(0.6).max(1.6).default(1),
  contrast: z.number().min(0.7).max(1.4).default(1.05),
  saturation: z.number().min(0.5).max(1.6).default(1.05),
  haze: z.number().min(0).max(1).default(0.45),
  cloudCoverage: z.number().min(0).max(1).default(0.55),
  godRays: z.number().min(0).max(1).default(0.6),
  bloom: z.number().min(0).max(1).default(0.55),
  grain: z.number().min(0).max(1).default(0.32),
  vignette: z.number().min(0).max(1).default(0.45),
  stars: z.number().min(0).max(1).default(0.6),
  particles: z.number().min(0).max(1).default(0.5),
});

export const cinematicSceneSpecSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    title: z.string().trim().min(1, "Give the scene a title.").max(80),
    subtitle: z.string().trim().max(140).default(""),
    kicker: z.string().trim().max(40).default("A CINEMATIC SCENE"),
    template: z.enum(CINEMATIC_TEMPLATE_IDS),
    orientation: z.enum(CINEMATIC_ORIENTATIONS).default("landscape"),
    quality: z.enum(CINEMATIC_QUALITIES).default("standard"),
    shots: z.array(cinematicShotSchema).min(1).max(CINEMATIC_LIMITS.maxShots),
    look: cinematicLookSchema.default({
      mood: "signature",
      accentColor: "#ffb27a",
      exposure: 1,
      contrast: 1.05,
      saturation: 1.05,
      haze: 0.45,
      cloudCoverage: 0.55,
      godRays: 0.6,
      bloom: 0.55,
      grain: 0.32,
      vignette: 0.45,
      stars: 0.6,
      particles: 0.5,
    }),
  })
  .superRefine((spec, ctx) => {
    const total = spec.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0);
    if (
      total < CINEMATIC_LIMITS.minDurationSeconds ||
      total > CINEMATIC_LIMITS.maxDurationSeconds
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["shots"],
        message: `Total scene duration must be ${CINEMATIC_LIMITS.minDurationSeconds}–${CINEMATIC_LIMITS.maxDurationSeconds} seconds (currently ${total}s). Adjust the shot durations.`,
      });
    }
    spec.shots.forEach((shot, index) => {
      if (index > 0 && shot.keyframes) {
        shot.keyframes.forEach((keyframe, k) => {
          if (k > 0 && keyframe.at < shot.keyframes![k - 1]!.at) {
            ctx.addIssue({
              code: "custom",
              path: ["shots", index, "keyframes", k, "at"],
              message: "Keyframes must be ordered from 0 to 1.",
            });
          }
        });
      }
      if (
        shot.keyframes &&
        (shot.keyframes[0]!.at > 0.001 || shot.keyframes[shot.keyframes.length - 1]!.at < 0.999)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["shots", index, "keyframes"],
          message: "Keyframe paths must start at 0 and end at 1.",
        });
      }
    });
  });

export type CinematicSceneSpec = z.infer<typeof cinematicSceneSpecSchema>;
export type CinematicShot = z.infer<typeof cinematicShotSchema>;
export type CinematicLook = z.infer<typeof cinematicLookSchema>;
export type CinematicKeyframe = z.infer<typeof cinematicKeyframeSchema>;

export function parseCinematicSceneSpec(input: unknown): CinematicSceneSpec {
  return cinematicSceneSpecSchema.parse(input);
}

/** Validates an untrusted value and returns a concise first error message. */
export function safeParseCinematicSceneSpec(
  input: unknown,
): { ok: true; spec: CinematicSceneSpec } | { ok: false; error: string } {
  const parsed = cinematicSceneSpecSchema.safeParse(input);
  if (parsed.success) return { ok: true, spec: parsed.data };
  const issue = parsed.error.issues[0];
  const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
  return {
    ok: false,
    error: `${path}${issue?.message ?? "Invalid cinematic scene configuration."}`,
  };
}

export function cinematicSceneDurationSeconds(spec: Pick<CinematicSceneSpec, "shots">): number {
  return spec.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0);
}

/** Allowed quality options for a scene whose total duration is known. */
export function cinematicQualityWarnings(
  spec: Pick<CinematicSceneSpec, "shots">,
): Partial<Record<CinematicQuality, string>> {
  const seconds = cinematicSceneDurationSeconds(spec);
  const warnings: Partial<Record<CinematicQuality, string>> = {};
  for (const quality of CINEMATIC_QUALITIES) {
    const max = CINEMATIC_QUALITY_PRESETS[quality].maxDurationSeconds;
    if (seconds > max) {
      warnings[quality] =
        `${CINEMATIC_QUALITY_PRESETS[quality].label} supports up to ${max}s per clip in this shared-CPU studio; shorten the scene or pick a faster quality.`;
    }
  }
  return warnings;
}

/** Normalizes a JSON spec's shots so total duration and shot count match a request. */
export function normalizeShotTiming(input: {
  shots: Array<{
    durationSeconds: number;
    cameraPreset: CinematicCameraPresetId;
    cameraIntensity?: number;
    fov?: number;
    transition?: "fade" | "cut";
    keyframes?: CinematicKeyframe[];
  }>;
  shotCount: number;
  durationSeconds: number;
}): CinematicShot[] {
  const targetCount = Math.max(
    CINEMATIC_LIMITS.minShots,
    Math.min(CINEMATIC_LIMITS.maxShots, input.shotCount),
  );
  const targetTotal = Math.max(
    CINEMATIC_LIMITS.minDurationSeconds,
    Math.min(CINEMATIC_LIMITS.maxDurationSeconds, Math.round(input.durationSeconds)),
  );
  const source = input.shots.slice(0, targetCount);
  while (source.length < targetCount) {
    const last = source[source.length - 1] ?? {
      durationSeconds: 4,
      cameraPreset: "push-in" as const,
    };
    const presetCycle: CinematicCameraPresetId[] = [
      "push-in",
      "orbit",
      "drone-forward",
      "crane-up",
    ];
    source.push({
      durationSeconds: Math.max(
        CINEMATIC_LIMITS.minShotSeconds,
        Math.min(CINEMATIC_LIMITS.maxShotSeconds, last.durationSeconds),
      ),
      cameraPreset: presetCycle[source.length % presetCycle.length]!,
      cameraIntensity: 1,
      transition: "fade",
    });
  }
  // Clamp each shot and distribute the remaining integer seconds to reach the
  // requested total while keeping every shot inside its own bounds.
  const durations = source.map((shot) =>
    Math.max(
      CINEMATIC_LIMITS.minShotSeconds,
      Math.min(CINEMATIC_LIMITS.maxShotSeconds, Math.round(shot.durationSeconds || 4)),
    ),
  );
  let remaining = targetTotal - durations.reduce((sum, value) => sum + value, 0);
  const maxSum = targetCount * CINEMATIC_LIMITS.maxShotSeconds;
  const minSum = targetCount * CINEMATIC_LIMITS.minShotSeconds;
  const clampedTotal = Math.max(minSum, Math.min(maxSum, targetTotal));
  remaining = clampedTotal - durations.reduce((sum, value) => sum + value, 0);
  // Add/remove seconds one at a time, cycling through shots in order.
  let guard = 0;
  while (remaining !== 0 && guard < 200) {
    guard += 1;
    const step = remaining > 0 ? 1 : -1;
    let changed = false;
    for (let i = 0; i < durations.length && remaining !== 0; i += 1) {
      const next = durations[i]! + step;
      if (next < CINEMATIC_LIMITS.minShotSeconds || next > CINEMATIC_LIMITS.maxShotSeconds)
        continue;
      durations[i] = next;
      remaining -= step;
      changed = true;
    }
    if (!changed) break;
  }
  return source.map((shot, index) => ({
    ...shot,
    durationSeconds: durations[index]!,
    cameraIntensity: shot.cameraIntensity ?? 1,
    transition: index === 0 ? "fade" : (shot.transition ?? "fade"),
  }));
}
