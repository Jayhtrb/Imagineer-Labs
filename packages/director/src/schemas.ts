import { EMOTIONS } from "@imagineer/voice";
import { z } from "zod";
import { ASPECT_RATIOS, PLATFORM_IDS } from "./presets";

/**
 * Creative document schemas. LLM-facing parsers are deliberately lenient
 * (trim/clip long text, fall back on unknown enum values) so a slightly
 * off-spec answer is repaired instead of rejected; stored documents are always
 * re-validated with the same schemas.
 */

const text = (max: number, min = 1) =>
  z
    .string()
    .transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max))
    .pipe(z.string().min(min));

const optionalText = (max: number) =>
  z
    .string()
    .transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max))
    .optional()
    .catch(undefined)
    .transform((s) => (s ? s : undefined));

const clampedNumber = (min: number, max: number, fallback: number) =>
  z.coerce
    .number()
    .catch(fallback)
    .transform((n) => (Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback));

const id = z.string().regex(/^[a-z0-9_-]{1,32}$/i);

// ─── Brief ─────────────────────────────────────────────────────────────────

export const briefSchema = z.object({
  idea: z.string().trim().min(10, "Describe the idea in at least 10 characters.").max(2000),
  platform: z.enum(PLATFORM_IDS).default("youtube"),
  aspect: z.enum(ASPECT_RATIOS).optional(),
  durationSeconds: z.coerce.number().int().min(5).max(600),
  tone: z.string().trim().max(80).default("confident and warm"),
  audience: z.string().trim().max(160).default("general audience"),
  language: z
    .string()
    .trim()
    .regex(/^[a-z]{2}(-[A-Za-z]{2})?$/)
    .default("en"),
  callToAction: z.string().trim().max(120).optional(),
  brandName: z.string().trim().max(60).optional(),
});
export type Brief = z.infer<typeof briefSchema>;

// ─── Concepts & hooks ──────────────────────────────────────────────────────

export const HOOK_STYLES = [
  "question",
  "bold_claim",
  "statistic",
  "story",
  "contrast",
  "curiosity",
] as const;

export const hookDraftSchema = z.object({
  text: text(160),
  style: z.enum(HOOK_STYLES).catch("bold_claim"),
});
export const hookSchema = hookDraftSchema.extend({ id });
export type Hook = z.infer<typeof hookSchema>;

export const conceptDraftSchema = z.object({
  title: text(80),
  logline: text(300),
  angle: text(300),
  tone: text(60).catch("confident"),
  hooks: z.array(hookDraftSchema).min(1).max(5),
});
export const conceptSchema = conceptDraftSchema.extend({
  id,
  hooks: z.array(hookSchema).min(1).max(5),
});
export type Concept = z.infer<typeof conceptSchema>;

export const conceptsResponseSchema = z.object({
  concepts: z.array(conceptDraftSchema).min(1).max(5),
});

// ─── Platform variations ───────────────────────────────────────────────────

export const variationDraftSchema = z.object({
  platform: z.enum(PLATFORM_IDS),
  hook: text(160),
  durationSeconds: clampedNumber(5, 600, 30).transform(Math.round),
  caption: optionalText(300),
  notes: optionalText(300),
});
export const variationSchema = variationDraftSchema.extend({ id, conceptId: id });
export type Variation = z.infer<typeof variationSchema>;
export const variationsResponseSchema = z.object({
  variations: z.array(variationDraftSchema).min(1).max(8),
});

// ─── Storyboard ────────────────────────────────────────────────────────────

export const LAYOUTS = ["title", "statement", "bullets", "stat", "split", "steps", "cta"] as const;
export const BACKGROUNDS = ["solid", "gradient", "radial", "glow"] as const;
export const ENTRANCES = ["fade", "slide", "pop", "zoom", "blur", "typewriter"] as const;
export const EMPHASES = ["none", "pulse", "float", "draw"] as const;
export const TRANSITION_TYPES = ["cut", "fade", "slide", "wipe", "zoom"] as const;
export const SCENE_PURPOSES = [
  "hook",
  "setup",
  "problem",
  "insight",
  "proof",
  "demo",
  "payoff",
  "cta",
  "other",
] as const;
export const PALETTES = ["brand", "sunset", "ocean", "mono", "neon", "paper"] as const;
export const MUSIC_MOODS = [
  "uplifting",
  "calm",
  "dramatic",
  "playful",
  "corporate",
  "none",
] as const;

export const narrationSchema = z.object({
  speaker: text(40).catch("Narrator"),
  text: text(800),
  emotion: z.enum(EMOTIONS).catch("neutral"),
  /** 1 = normal pacing. */
  pace: clampedNumber(0.7, 1.3, 1),
});
export type Narration = z.infer<typeof narrationSchema>;

export const visualSchema = z.object({
  layout: z.enum(LAYOUTS).catch("title"),
  headline: text(120),
  subtext: optionalText(200),
  items: z
    .array(text(80))
    .max(5)
    .optional()
    .catch(undefined)
    .transform((v) => (v?.length ? v : undefined)),
  stat: z
    .object({ value: text(12), label: text(60) })
    .optional()
    .catch(undefined),
  background: z.enum(BACKGROUNDS).catch("gradient"),
});

export const animationSchema = z
  .object({
    entrance: z.enum(ENTRANCES).catch("fade"),
    emphasis: z.enum(EMPHASES).catch("none"),
  })
  .catch({ entrance: "fade", emphasis: "none" });

export const transitionSchema = z
  .object({
    type: z.enum(TRANSITION_TYPES).catch("fade"),
    direction: z.enum(["left", "right", "up", "down"]).catch("left"),
    durationSeconds: clampedNumber(0, 1.5, 0.5),
  })
  .catch({ type: "fade", direction: "left", durationSeconds: 0.5 });

export const sceneDraftSchema = z.object({
  title: text(60),
  purpose: z.enum(SCENE_PURPOSES).catch("other"),
  durationSeconds: clampedNumber(1, 60, 5),
  visual: visualSchema,
  animation: animationSchema,
  transition: transitionSchema,
  narration: narrationSchema.nullable().catch(null),
  directorNotes: optionalText(300),
});
export const sceneSchema = sceneDraftSchema.extend({ id });
export type StoryboardScene = z.infer<typeof sceneSchema>;

export const storyboardDraftSchema = z.object({
  title: text(100),
  palette: z.enum(PALETTES).catch("brand"),
  music: z
    .object({
      mood: z.enum(MUSIC_MOODS).catch("uplifting"),
      bpm: clampedNumber(60, 160, 96).transform(Math.round),
    })
    .catch({ mood: "uplifting", bpm: 96 }),
  scenes: z.array(sceneDraftSchema).min(1).max(20),
});
export const storyboardSchema = storyboardDraftSchema.extend({
  scenes: z.array(sceneSchema).min(1).max(20),
});
export type Storyboard = z.infer<typeof storyboardSchema>;

// ─── Cast ──────────────────────────────────────────────────────────────────

export const castVoiceSchema = z.object({
  connectionId: z.string().min(1).max(64),
  voiceId: z.string().min(1).max(200),
  voiceName: z.string().max(200).optional(),
  modelId: z.string().max(100).optional(),
});

export const castMemberSchema = z.object({
  speaker: text(40),
  description: optionalText(160),
  voiceStyle: z.enum(["female", "male", "neutral"]).catch("neutral"),
  voice: castVoiceSchema.optional(),
});
export type CastMember = z.infer<typeof castMemberSchema>;

export const storyboardResponseSchema = storyboardDraftSchema.extend({
  cast: z
    .array(castMemberSchema.omit({ voice: true }))
    .max(6)
    .catch([]),
});

// ─── Creative document (one per version) ───────────────────────────────────

export const creativeDocumentSchema = z.object({
  docVersion: z.literal(1),
  brief: briefSchema,
  concepts: z.array(conceptSchema).max(10).default([]),
  selectedConceptId: id.optional(),
  selectedHookId: id.optional(),
  variations: z.array(variationSchema).max(20).default([]),
  storyboard: storyboardSchema.nullable().default(null),
  cast: z.array(castMemberSchema).max(8).default([]),
});
export type CreativeDocument = z.infer<typeof creativeDocumentSchema>;

export function newDocument(brief: Brief): CreativeDocument {
  return { docVersion: 1, brief, concepts: [], variations: [], storyboard: null, cast: [] };
}

// ─── Ids ───────────────────────────────────────────────────────────────────

/** Next free id with a prefix (`c1`, `c2`…), unique within `existing`. */
export function nextId(prefix: string, existing: Iterable<string>): string {
  const used = new Set(existing);
  for (let i = 1; ; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
}
