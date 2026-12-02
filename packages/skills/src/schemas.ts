import { z } from "zod";

/**
 * Shared vocabulary for the Skill Library & Virality Lab. The platform list
 * mirrors `public.skills.platform` / `public.virality_reviews.platform` check
 * constraints in the database, and the kinds/targets mirror their enums.
 */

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

export const SKILL_KINDS = ["hook", "template", "framework", "technique"] as const;
export type SkillKind = (typeof SKILL_KINDS)[number];

export const SKILL_SOURCES = ["builtin", "user", "analysis"] as const;
export type SkillSource = (typeof SKILL_SOURCES)[number];

export const VIRALITY_TARGETS = ["hook", "script", "storyboard"] as const;
export type ViralityTarget = (typeof VIRALITY_TARGETS)[number];

/**
 * Skill content is intentionally loose: built-in seeds use `beats`, `acts`,
 * `templates` and `steps` shapes, and user skills may carry any object. The
 * only hard requirement is that it is an object with at least one key.
 */
export const skillContentSchema = z
  .record(z.string(), z.unknown())
  .refine((value) => Object.keys(value).length >= 1, "Content needs at least one field.");

export const skillInputSchema = z.object({
  name: z.string().trim().min(1, "Give the skill a name.").max(160),
  kind: z.enum(SKILL_KINDS),
  description: z.string().trim().max(2000).optional(),
  content: skillContentSchema,
  platform: z.enum(PLATFORM_IDS).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

export type SkillInput = z.infer<typeof skillInputSchema>;

/**
 * The Virality Lab reviews one concrete artefact (a hook, script or
 * storyboard). Content is an object (the migration enforces
 * `jsonb_typeof(content) = 'object'`); callers wrap free text in `{ text }`.
 */
export const viralityContentSchema = z
  .record(z.string(), z.unknown())
  .refine((value) => Object.keys(value).length >= 1, "Add something to review.");

export const viralityInputSchema = z.object({
  targetType: z.enum(VIRALITY_TARGETS),
  content: viralityContentSchema,
  platform: z.enum(PLATFORM_IDS).nullable().optional(),
});

export type ViralityInput = z.infer<typeof viralityInputSchema>;

/** 0–100 scores. `overall` is the headline number shown in the UI. */
export const scoresSchema = z.object({
  hookStrength: z.number().min(0).max(100),
  retention: z.number().min(0).max(100),
  clarity: z.number().min(0).max(100),
  platformFit: z.number().min(0).max(100),
  overall: z.number().min(0).max(100),
});
export type Scores = z.infer<typeof scoresSchema>;

export const viralityFeedbackSchema = z.object({
  strengths: z.array(z.string()),
  weaknesses: z.array(z.string()),
  suggestions: z.array(z.string()),
  improvedVersion: z.string().optional(),
  headline: z.string().min(1),
});
export type ViralityFeedback = z.infer<typeof viralityFeedbackSchema>;

export const viralityOutputSchema = z.object({
  scores: scoresSchema,
  feedback: viralityFeedbackSchema,
});
export type ViralityOutput = z.infer<typeof viralityOutputSchema>;
