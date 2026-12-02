import { FPS_PRESETS, LIMITS } from "@imagineer/video-core";
import { z } from "zod";

export const projectInputSchema = z.object({
  name: z.string().trim().min(1, "Give the project a name.").max(120),
  description: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((v) => v || undefined),
});

export const TEMPLATES = ["demo", "blank"] as const;

export const newCompositionSchema = z.object({
  projectId: z.uuid(),
  name: z.string().trim().min(1, "Give the composition a name.").max(120),
  template: z.enum(TEMPLATES),
  width: z.coerce.number().int().min(LIMITS.minDimension).max(LIMITS.maxWidth),
  height: z.coerce.number().int().min(LIMITS.minDimension).max(LIMITS.maxHeight),
  fps: z.coerce.number().int().min(LIMITS.minFps).max(LIMITS.maxFps),
});

export const compositionSettingsSchema = z.object({
  compositionId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  width: z.coerce.number().int().min(LIMITS.minDimension).max(LIMITS.maxWidth),
  height: z.coerce.number().int().min(LIMITS.minDimension).max(LIMITS.maxHeight),
  fps: z.coerce.number().int().min(LIMITS.minFps).max(LIMITS.maxFps),
  /** scene id → seconds */
  sceneSeconds: z.record(z.string(), z.coerce.number().min(0.04).max(600)),
  /** Revision the form was rendered from (stale saves are rejected). */
  expectedRevision: z.coerce.number().int().min(1).optional(),
});

export const specUpdateSchema = z.object({
  compositionId: z.uuid(),
  spec: z.string().max(LIMITS.maxSpecBytes, "The composition is too large."),
  expectedRevision: z.coerce.number().int().min(1),
  /** What produced the change, for history. */
  source: z.enum(["code", "ai_assistant", "script"]).default("code"),
  summary: z.string().trim().max(200).optional(),
});

export { FPS_PRESETS };
