import type { PlatformId } from "@imagineer/director";
import { z } from "zod";

/**
 * Structural probe of an imported reference video, produced by the render
 * worker's ffmpeg/ffprobe pass. Values are best-effort: scene cuts degrade to
 * an empty list and fps/duration fall back to what ffprobe's format block
 * reports, so the schema accepts zeroed/empty values.
 */
export const probeSchema = z.object({
  durationSeconds: z.number().nonnegative(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  fps: z.number().nonnegative(),
  hasAudio: z.boolean(),
  hasVoice: z.boolean().optional(),
  cuts: z.array(z.object({ at: z.number().nonnegative(), strength: z.number().optional() })),
  scenes: z.array(z.object({ start: z.number().nonnegative(), end: z.number().nonnegative() })),
});
export type Probe = z.infer<typeof probeSchema>;

/** Creative reading of the reference video: hooks, pacing, scenes and patterns. */
export const insightsSchema = z.object({
  hooks: z.array(
    z.object({ type: z.string(), description: z.string(), timestamp: z.number().optional() }),
  ),
  pacing: z.object({
    overall: z.string(),
    cutsPerMinute: z.number().optional(),
    notes: z.string(),
  }),
  scenes: z.array(
    z.object({
      index: z.number().int(),
      start: z.number(),
      end: z.number(),
      summary: z.string(),
      purpose: z.string(),
    }),
  ),
  transitions: z.array(z.object({ type: z.string(), notes: z.string() })),
  narration: z.object({ tone: z.string(), style: z.string(), observations: z.string() }),
  visualPatterns: z.array(z.object({ pattern: z.string(), description: z.string() })),
});
export type Insights = z.infer<typeof insightsSchema>;

/** Actionable production guidance distilled from the insights. */
export const guidanceSchema = z.object({
  recommendations: z.array(z.string()),
  templates: z.array(z.object({ name: z.string(), description: z.string() })),
  dos: z.array(z.string()),
  donts: z.array(z.string()),
});
export type Guidance = z.infer<typeof guidanceSchema>;

export const analysisOutputSchema = z.object({
  insights: insightsSchema,
  guidance: guidanceSchema,
});
export type AnalysisOutput = z.infer<typeof analysisOutputSchema>;

export interface DirectorBriefSeed {
  title: string;
  idea: string;
  tone: string;
  audience: string;
  platform: PlatformId;
  durationSeconds: number;
}

/**
 * Maps a reference video's guidance (plus its name and probe facts) to a plain
 * object that pre-fills the AI Director's brief. The Director's `briefSchema`
 * remains the source of truth; this only assembles a sensible starting point.
 */
export function guidanceToDirectorBrief(input: {
  guidance: Guidance;
  name: string;
  description?: string | null;
  durationSeconds?: number | null;
  tone?: string | null;
  audience?: string | null;
  hook?: string | null;
}): DirectorBriefSeed {
  const recommendation = input.guidance.recommendations[0];
  const base = input.hook?.trim() || input.description?.trim() || recommendation || "";
  const fallback = `A video inspired by ${input.name.trim() || "the reference"} with practical takeaways.`;
  const duration =
    input.durationSeconds != null && Number.isFinite(input.durationSeconds)
      ? Math.round(input.durationSeconds)
      : 30;

  return {
    title: input.name.trim().slice(0, 120) || "Reference video",
    idea: (base.length >= 10 ? base : fallback).slice(0, 2000),
    tone: (input.tone?.trim() || "confident and warm").slice(0, 80),
    audience: (input.audience?.trim() || "general audience").slice(0, 160),
    platform: "youtube",
    durationSeconds: Math.min(600, Math.max(5, duration)),
  };
}
