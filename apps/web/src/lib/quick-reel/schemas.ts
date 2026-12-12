import { PLATFORM_IDS } from "@imagineer/director";
import { z } from "zod";

/** Validated input for starting a Quick Reel. */
export const quickReelInputSchema = z.object({
  idea: z
    .string()
    .trim()
    .min(10, "Describe the reel in at least 10 characters.")
    .max(1500, "Keep the idea under 1500 characters."),
  platform: z.enum(PLATFORM_IDS).default("tiktok"),
  durationSeconds: z.coerce.number().int().min(5).max(180),
  tone: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((v) => (v ? v : undefined)),
  audience: z
    .string()
    .trim()
    .max(160)
    .optional()
    .transform((v) => (v ? v : undefined)),
  includeImages: z.boolean().default(true),
  useSkills: z.boolean().default(true),
});

export type QuickReelInputValues = z.infer<typeof quickReelInputSchema>;

export const QUICK_REEL_STAGES = [
  "concepts",
  "storyboard",
  "approve",
  "narration",
  "images",
  "connector",
  "render",
] as const;
export type QuickReelStage = (typeof QUICK_REEL_STAGES)[number];
