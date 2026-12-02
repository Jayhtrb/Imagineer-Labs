import {
  PLATFORM_IDS,
  SKILL_KINDS,
  VIRALITY_TARGETS,
  skillContentSchema,
  type SkillKind,
  type ViralityTarget,
} from "@imagineer/skills";
import { z } from "zod";

/**
 * Server-action input schemas for the Skill Library & Virality Lab. These
 * mirror the package schemas but are shaped for `FormData`: strings are
 * trimmed/coerced, tags arrive comma-separated, and content arrives as a JSON
 * string the action parses into an object.
 */

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const PLATFORM_OPTIONS = [...PLATFORM_IDS] as const;
export const SKILL_KIND_OPTIONS = [...SKILL_KINDS] as const;
export const VIRALITY_TARGET_OPTIONS = [...VIRALITY_TARGETS] as const;

export const skillActionSchema = z.object({
  name: z.string().trim().min(1, "Give the skill a name.").max(160),
  kind: z.enum(SKILL_KINDS),
  description: optionalText(2000),
  platform: z.enum(PLATFORM_IDS).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  content: skillContentSchema,
});

export const updateSkillSchema = skillActionSchema.extend({ id: z.uuid() });

export const deleteSkillSchema = z.object({ id: z.uuid() });

export const runReviewSchema = z.object({
  targetType: z.enum(VIRALITY_TARGETS),
  content: z.record(z.string(), z.unknown()).refine((v) => Object.keys(v).length >= 1),
  platform: z.enum(PLATFORM_IDS).optional(),
});

export const deleteReviewSchema = z.object({ id: z.uuid() });

/** Parses a JSON string from the form into a loose object (min 1 key). */
export function parseContentJson(
  raw: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Content must be valid JSON." };
  }
  const parsed = skillContentSchema.safeParse(json);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: parsed.error.issues[0]?.message ?? "Content must be a JSON object." };
}

/** Splits a comma-separated tag string into a trimmed, deduplicated list. */
export function parseTags(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ].slice(0, 20);
}

export const PLATFORM_LABELS: Record<(typeof PLATFORM_OPTIONS)[number], string> = {
  youtube: "YouTube",
  youtube_shorts: "YouTube Shorts",
  tiktok: "TikTok",
  instagram_reels: "Instagram Reels",
  instagram_feed: "Instagram feed",
  linkedin: "LinkedIn",
  x: "X (Twitter)",
  custom: "Custom",
};

export const SKILL_KIND_LABELS: Record<SkillKind, string> = {
  hook: "Hook",
  template: "Template",
  framework: "Framework",
  technique: "Technique",
};

export const VIRALITY_TARGET_LABELS: Record<ViralityTarget, string> = {
  hook: "Hook",
  script: "Script",
  storyboard: "Storyboard",
};
