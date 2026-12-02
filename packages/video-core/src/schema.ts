import { z } from "zod";
import { LIMITS } from "./limits";

/**
 * Composition schema v1 — the renderer-independent source of truth.
 *
 * A composition is *data*, never executable code: renderers (React preview,
 * server MP4 renderer, future adapters) interpret it. This keeps user-edited
 * specs safe to render on shared workers.
 */
export const SCHEMA_VERSION = 1;

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "Use 1–64 letters, numbers, - or _.");
const frames = z.number().int().min(0).max(LIMITS.maxDurationInFrames);
const positiveFrames = z.number().int().min(1).max(LIMITS.maxDurationInFrames);
const finite = z.number().finite();

/** CSS-like colors: #rgb, #rrggbb, #rrggbbaa, rgb()/rgba(), or `transparent`. */
export const colorSchema = z
  .string()
  .regex(
    /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)|transparent)$/,
    "Use a hex color (#ff6b1a), rgb()/rgba() or transparent.",
  );

const gradientStop = z.object({ offset: z.number().min(0).max(1), color: colorSchema });

export const fillSchema = z.union([
  colorSchema,
  z.object({
    type: z.literal("linear"),
    angle: finite.default(90),
    stops: z.array(gradientStop).min(2).max(16),
  }),
  z.object({
    type: z.literal("radial"),
    cx: z.number().min(0).max(1).default(0.5),
    cy: z.number().min(0).max(1).default(0.5),
    r: z.number().min(0).max(2).default(0.5),
    stops: z.array(gradientStop).min(2).max(16),
  }),
]);

export const EASINGS = [
  "linear",
  "easeIn",
  "easeOut",
  "easeInOut",
  "easeOutBack",
  "easeOutElastic",
  "step",
] as const;
export const easingSchema = z.enum(EASINGS);

export const ANIMATABLE_PROPERTIES = [
  "x",
  "y",
  "opacity",
  "scale",
  "scaleX",
  "scaleY",
  "rotation",
  "width",
  "height",
  "blur",
] as const;
export const animatablePropertySchema = z.enum(ANIMATABLE_PROPERTIES);

export const keyframeSchema = z.object({
  /** Frame relative to the layer's start. */
  frame: frames,
  value: finite,
  /** Easing used from this keyframe to the next. */
  easing: easingSchema.default("easeInOut"),
});

export const animationSchema = z.object({
  property: animatablePropertySchema,
  keyframes: z.array(keyframeSchema).min(1).max(LIMITS.maxKeyframesPerAnimation),
});

export const PRESETS = [
  "fade",
  "slideUp",
  "slideDown",
  "slideLeft",
  "slideRight",
  "pop",
  "zoom",
  "blur",
] as const;
export const presetSchema = z.object({
  type: z.enum(PRESETS),
  durationInFrames: positiveFrames.default(15),
  easing: easingSchema.default("easeOut"),
  /** Distance in px for slides. */
  distance: z.number().min(0).max(4000).default(80),
});

const layerBase = {
  id,
  name: z.string().max(80).optional(),
  /** Start frame relative to the scene start. */
  from: frames.default(0),
  /** Defaults to the rest of the scene. */
  durationInFrames: positiveFrames.optional(),
  x: finite.default(0),
  y: finite.default(0),
  /** Anchor point as a fraction of the layer box (0.5 = centre). */
  anchorX: z.number().min(0).max(1).default(0.5),
  anchorY: z.number().min(0).max(1).default(0.5),
  rotation: finite.default(0),
  scale: z.number().min(0).max(100).default(1),
  opacity: z.number().min(0).max(1).default(1),
  blur: z.number().min(0).max(200).default(0),
  enter: presetSchema.optional(),
  exit: presetSchema.optional(),
  animations: z.array(animationSchema).max(32).default([]),
};

export const textLayerSchema = z.object({
  ...layerBase,
  type: z.literal("text"),
  /** Use `\n` for line breaks. */
  text: z.string().max(LIMITS.maxTextLength),
  fontFamily: z
    .string()
    .regex(/^[A-Za-z0-9 _-]{1,64}$/)
    .default("Inter"),
  fontSize: z.number().min(1).max(1000).default(64),
  fontWeight: z
    .union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)])
    .default(700),
  fill: fillSchema.default("#f5f6f8"),
  align: z.enum(["start", "middle", "end"]).default("middle"),
  lineHeight: z.number().min(0.5).max(4).default(1.2),
  letterSpacing: z.number().min(-50).max(200).default(0),
  /** Reveal characters progressively over this many frames. */
  typewriterFrames: frames.optional(),
  shadow: z
    .object({ color: colorSchema, blur: z.number().min(0).max(100), offsetY: finite.default(0) })
    .optional(),
});

export const shapeLayerSchema = z.object({
  ...layerBase,
  type: z.literal("shape"),
  shape: z.enum(["rect", "ellipse", "polygon", "line"]),
  width: z.number().min(0).max(20_000).default(100),
  height: z.number().min(0).max(20_000).default(100),
  fill: fillSchema.default("#ff6b1a"),
  stroke: colorSchema.optional(),
  strokeWidth: z.number().min(0).max(500).default(0),
  cornerRadius: z.number().min(0).max(10_000).default(0),
  /** Polygon points relative to the box, 0–1. */
  points: z
    .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]))
    .min(3)
    .max(64)
    .optional(),
  /** Animate drawing of the stroke (0→1) over this many frames. */
  drawFrames: frames.optional(),
});

export const imageLayerSchema = z.object({
  ...layerBase,
  type: z.literal("image"),
  assetId: id,
  width: z.number().min(1).max(20_000),
  height: z.number().min(1).max(20_000),
  fit: z.enum(["cover", "contain", "fill"]).default("cover"),
  cornerRadius: z.number().min(0).max(10_000).default(0),
});

export const layerSchema = z.discriminatedUnion("type", [
  textLayerSchema,
  shapeLayerSchema,
  imageLayerSchema,
]);

export const TRANSITIONS = ["fade", "slide", "wipe", "zoom"] as const;
export const transitionSchema = z.object({
  type: z.enum(TRANSITIONS),
  durationInFrames: positiveFrames,
  direction: z.enum(["left", "right", "up", "down"]).default("left"),
  easing: easingSchema.default("easeInOut"),
});

export const sceneSchema = z.object({
  id,
  name: z.string().max(80).optional(),
  durationInFrames: positiveFrames,
  background: fillSchema.optional(),
  /** Overlaps the end of the previous scene. Ignored on the first scene. */
  transitionIn: transitionSchema.optional(),
  layers: z.array(layerSchema).max(LIMITS.maxLayersPerScene).default([]),
});

/** Procedural audio: generated deterministically from notes, so specs stay tiny. */
export const synthNoteSchema = z.object({
  /** Seconds from the start of the asset. */
  time: z.number().min(0).max(600),
  duration: z.number().min(0.01).max(60),
  /** MIDI note number (69 = A4). */
  midi: z.number().int().min(0).max(127),
  velocity: z.number().min(0).max(1).default(0.8),
});

export const assetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("image"),
    /** data: URI (png, jpeg, webp, svg+xml) or an https URL allowed by the renderer. */
    src: z
      .string()
      .max(1_500_000)
      .regex(
        /^(data:image\/(png|jpeg|webp|svg\+xml)[;,]|https:\/\/)/,
        "Use a data:image URI or an https URL.",
      ),
  }),
  z.object({
    /**
     * An image from the workspace asset library (`public.assets`). The spec
     * stores only the immutable asset id and the SHA-256 of its bytes — never
     * a URL or the bytes. Previews resolve it to a short-lived signed URL;
     * renderers load it inside the composition's workspace and verify the hash.
     */
    kind: z.literal("library_image"),
    libraryAssetId: z.uuid(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, "Use the asset's lowercase hex SHA-256."),
    width: z.number().int().min(1).max(20_000),
    height: z.number().int().min(1).max(20_000),
    /** Display-only snapshot. */
    label: z.string().max(200).optional(),
  }),
  z.object({
    kind: z.literal("synth"),
    durationSeconds: z.number().min(0.1).max(600),
    waveform: z.enum(["sine", "triangle", "square", "sawtooth"]).default("triangle"),
    notes: z.array(synthNoteSchema).max(5000),
    attack: z.number().min(0).max(5).default(0.01),
    release: z.number().min(0).max(10).default(0.3),
    gain: z.number().min(0).max(1).default(0.25),
  }),
  z.object({
    /**
     * Generated speech stored by the voice engine (`voice_generations`). The
     * spec stores only a reference; renderers resolve it to WAV bytes inside
     * the composition's workspace, so audio survives provider changes.
     */
    kind: z.literal("voice"),
    generationId: z.uuid(),
    durationMs: z.number().int().min(1).max(3_600_000),
    /** Display-only snapshot. */
    label: z.string().max(200).optional(),
  }),
  z.object({
    kind: z.literal("audio"),
    src: z
      .string()
      .max(1_500_000)
      .regex(
        /^(data:audio\/(wav|x-wav|mpeg|mp4|ogg|aac)[;,]|https:\/\/)/,
        "Use a data:audio URI or an https URL.",
      ),
  }),
]);

export const AUDIO_ROLES = ["music", "voiceover", "dialogue", "sfx"] as const;

export const audioTrackSchema = z.object({
  id,
  assetId: id,
  /** Mixer bus. Voiceover and dialogue duck the music bus. */
  role: z.enum(AUDIO_ROLES).default("music"),
  /** Anchor to a scene: `startFrame` is then relative to that scene, so narration follows scene edits. */
  sceneId: id.optional(),
  /** Global frame where playback starts (or scene-relative when `sceneId` is set). */
  startFrame: frames.default(0),
  /** Character / speaker name for dialogue. */
  speaker: z.string().trim().max(80).optional(),
  /** Narration segment this track was created from (for regeneration). */
  segmentId: z.uuid().optional(),
  /** Seconds to skip at the start of the asset. */
  trimStartSeconds: z.number().min(0).max(3600).default(0),
  durationInFrames: positiveFrames.optional(),
  volume: z.number().min(0).max(2).default(1),
  fadeInFrames: frames.default(0),
  fadeOutFrames: frames.default(0),
});

export const subtitleCueSchema = z.object({
  startFrame: frames,
  endFrame: frames,
  text: z.string().min(1).max(500),
});

export const subtitleStyleSchema = z.object({
  /** Burn subtitles into the video frames (they are always also exported as a track). */
  burnIn: z.boolean().default(true),
  fontSize: z.number().min(8).max(200).default(36),
  color: colorSchema.default("#ffffff"),
  background: colorSchema.default("rgba(11,12,15,0.72)"),
  /** Distance from the bottom edge in px. */
  marginBottom: z.number().min(0).max(2000).default(48),
});

export const audioMixSchema = z.object({
  music: z.number().min(0).max(2).default(1),
  voiceover: z.number().min(0).max(2).default(1),
  dialogue: z.number().min(0).max(2).default(1),
  sfx: z.number().min(0).max(2).default(1),
  /** Lower music while voiceover/dialogue plays. */
  ducking: z
    .object({
      enabled: z.boolean().default(true),
      /** Music gain while speech plays (0–1). */
      musicLevel: z.number().min(0).max(1).default(0.3),
      /** Ramp length in frames. */
      fadeFrames: z.number().int().min(0).max(600).default(6),
    })
    .default({ enabled: true, musicLevel: 0.3, fadeFrames: 6 }),
});

export const DEFAULT_AUDIO_MIX = {
  music: 1,
  voiceover: 1,
  dialogue: 1,
  sfx: 1,
  ducking: { enabled: true, musicLevel: 0.3, fadeFrames: 6 },
} as const;

export const compositionSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    name: z.string().trim().min(1).max(120),
    width: z.number().int().min(LIMITS.minDimension).max(LIMITS.maxWidth),
    height: z.number().int().min(LIMITS.minDimension).max(LIMITS.maxHeight),
    fps: z.number().int().min(LIMITS.minFps).max(LIMITS.maxFps),
    background: fillSchema.default("#0b0c0f"),
    scenes: z.array(sceneSchema).min(1).max(LIMITS.maxScenes),
    assets: z.record(id, assetSchema).default({}),
    audio: z.array(audioTrackSchema).max(LIMITS.maxAudioTracks).default([]),
    audioMix: audioMixSchema.default(DEFAULT_AUDIO_MIX),
    subtitles: z.array(subtitleCueSchema).max(LIMITS.maxSubtitleCues).default([]),
    subtitleStyle: subtitleStyleSchema.default({
      burnIn: true,
      fontSize: 36,
      color: "#ffffff",
      background: "rgba(11,12,15,0.72)",
      marginBottom: 48,
    }),
  })
  .superRefine((c, ctx) => {
    // H.264 with yuv420p needs even dimensions.
    if (c.width % 2 || c.height % 2) {
      ctx.addIssue({
        code: "custom",
        path: ["width"],
        message: "Width and height must be even numbers.",
      });
    }
    const seen = new Set<string>();
    c.scenes.forEach((scene, i) => {
      if (seen.has(scene.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["scenes", i, "id"],
          message: `Duplicate scene id "${scene.id}".`,
        });
      }
      seen.add(scene.id);
      const prev = c.scenes[i - 1];
      if (scene.transitionIn && prev) {
        const max = Math.min(prev.durationInFrames, scene.durationInFrames);
        if (scene.transitionIn.durationInFrames > max) {
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "transitionIn", "durationInFrames"],
            message: `Transition is longer than an adjacent scene (max ${max} frames).`,
          });
        }
      }
      const layerIds = new Set<string>();
      scene.layers.forEach((layer, j) => {
        if (layerIds.has(layer.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "layers", j, "id"],
            message: `Duplicate layer id "${layer.id}".`,
          });
        }
        layerIds.add(layer.id);
        if (layer.type === "image" && !c.assets[layer.assetId]) {
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "layers", j, "assetId"],
            message: `Unknown asset "${layer.assetId}".`,
          });
        } else if (layer.type === "image" && !isImageAsset(c.assets[layer.assetId])) {
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "layers", j, "assetId"],
            message: `Asset "${layer.assetId}" is not an image.`,
          });
        }
      });
    });
    const trackIds = new Set<string>();
    c.audio.forEach((track, i) => {
      const asset = c.assets[track.assetId];
      if (!asset || isImageAsset(asset)) {
        ctx.addIssue({
          code: "custom",
          path: ["audio", i, "assetId"],
          message: `Unknown audio asset "${track.assetId}".`,
        });
      }
      if (trackIds.has(track.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["audio", i, "id"],
          message: `Duplicate audio track id "${track.id}".`,
        });
      }
      trackIds.add(track.id);
      if (track.sceneId && !seen.has(track.sceneId)) {
        ctx.addIssue({
          code: "custom",
          path: ["audio", i, "sceneId"],
          message: `Unknown scene "${track.sceneId}".`,
        });
      }
    });
    c.subtitles.forEach((cue, i) => {
      if (cue.endFrame <= cue.startFrame) {
        ctx.addIssue({
          code: "custom",
          path: ["subtitles", i, "endFrame"],
          message: "Subtitle must end after it starts.",
        });
      }
    });
  });

export type CompositionInput = z.input<typeof compositionSchema>;
export type Composition = z.output<typeof compositionSchema>;
export type Scene = Composition["scenes"][number];
export type Layer = Scene["layers"][number];
export type TextLayer = Extract<Layer, { type: "text" }>;
export type ShapeLayer = Extract<Layer, { type: "shape" }>;
export type ImageLayer = Extract<Layer, { type: "image" }>;
export type Fill = z.output<typeof fillSchema>;
export type Easing = z.output<typeof easingSchema>;
export type Transition = z.output<typeof transitionSchema>;
export type Asset = z.output<typeof assetSchema>;
export type SynthAsset = Extract<Asset, { kind: "synth" }>;
export type VoiceAsset = Extract<Asset, { kind: "voice" }>;
export type LibraryImageAsset = Extract<Asset, { kind: "library_image" }>;

/** Image assets: inline/remote (`image`) or from the workspace library (`library_image`). */
export function isImageAsset(
  asset: Asset | undefined,
): asset is Extract<Asset, { kind: "image" | "library_image" }> {
  return asset?.kind === "image" || asset?.kind === "library_image";
}

/**
 * Preview-only: swaps library images for `image` assets pointing at resolved
 * (signed) URLs. Never persist the result — signed URLs expire. Library images
 * without a URL are left as-is and draw nothing.
 */
export function withResolvedImageSources(
  c: Composition,
  urls: Readonly<Record<string, string>> | undefined,
): Composition {
  if (!urls) return c;
  let changed = false;
  const assets: Record<string, Asset> = {};
  for (const [id, asset] of Object.entries(c.assets)) {
    const url = asset.kind === "library_image" ? urls[id] : undefined;
    if (url) {
      assets[id] = { kind: "image", src: url };
      changed = true;
    } else assets[id] = asset;
  }
  return changed ? { ...c, assets } : c;
}
export type AudioRole = (typeof AUDIO_ROLES)[number];
export type AudioMix = z.output<typeof audioMixSchema>;
export type AudioTrack = Composition["audio"][number];
export type SubtitleCue = Composition["subtitles"][number];
export type AnimatableProperty = z.output<typeof animatablePropertySchema>;

export type ParseResult =
  | { success: true; composition: Composition }
  | { success: false; errors: { path: string; message: string }[] };

/** Validates and normalises (applies defaults) an untrusted composition. */
export function parseComposition(input: unknown): ParseResult {
  const result = compositionSchema.safeParse(input);
  if (result.success) {
    const duration = getCompositionDurationUnchecked(result.data);
    if (duration > LIMITS.maxDurationInFrames) {
      return {
        success: false,
        errors: [
          {
            path: "scenes",
            message: `Composition is longer than ${LIMITS.maxDurationInFrames} frames.`,
          },
        ],
      };
    }
    return { success: true, composition: result.data };
  }
  return {
    success: false,
    errors: result.error.issues.slice(0, 50).map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

/** Throws a readable error for invalid input. */
export function assertComposition(input: unknown): Composition {
  const result = parseComposition(input);
  if (!result.success) {
    throw new Error(
      `Invalid composition: ${result.errors.map((e) => `${e.path || "(root)"}: ${e.message}`).join("; ")}`,
    );
  }
  return result.composition;
}

/** Scenes play back-to-back; a scene's `transitionIn` overlaps the previous scene. */
export function getCompositionDurationUnchecked(c: Pick<Composition, "scenes">): number {
  return c.scenes.reduce(
    (total, scene, i) =>
      total + scene.durationInFrames - (i > 0 ? (scene.transitionIn?.durationInFrames ?? 0) : 0),
    0,
  );
}
