import "server-only";

import { getCompositionDuration, setSceneDurations, type Composition } from "@imagineer/video-core";
import {
  CapabilityError,
  sceneDurationSeconds,
  type ProductionRunRecord,
  type UsageRecord,
} from "@imagineer/production";
import { generateSegment, placeSegmentOnTimeline } from "@/lib/voice/service";
import { getComposition, updateCompositionSpec, type DB } from "@/lib/video/service";
import {
  correctionSpeedFactor,
  evaluateDuration,
  resolveDurationPolicy,
  roundSeconds,
  type DurationEvaluation,
  type DurationPolicy,
} from "./duration-policy";
import { estimateUsageCost } from "./pricing";

export interface DurationComplianceResult extends DurationEvaluation {
  toleranceSource: DurationPolicy["source"];
  originallyMeasuredSeconds: number;
  correctionAttempted: boolean;
  correctionMethod: "none" | "pad" | "compress" | "narration_speed";
  correctionSucceeded: boolean;
  correctionNotes: string[];
  /** Usage incurred by a narration-speed correction attempt (not duplicated per poll). */
  usage: UsageRecord[];
  compositionRevision: number | null;
}

function compositionSeconds(composition: Composition): number {
  if (!composition.fps) return 0;
  return roundSeconds(getCompositionDuration(composition) / composition.fps);
}

type SegmentRow = {
  id: string;
  scene_id: string | null;
  script: string;
  settings: unknown;
  current_generation_id: string | null;
  voice_provider: string;
  model_id: string | null;
  position: number;
};

async function loadPlacedNarrationSegments(
  db: DB,
  compositionId: string,
  composition: Composition,
): Promise<SegmentRow[]> {
  const segmentIds = [
    ...new Set(composition.audio.map((track) => track.segmentId).filter(Boolean)),
  ];
  if (segmentIds.length === 0) return [];
  const { data, error } = await db
    .from("narration_segments")
    .select(
      "id, scene_id, script, settings, current_generation_id, voice_provider, model_id, position",
    )
    .eq("composition_id", compositionId)
    .in("id", segmentIds as string[])
    .order("position");
  if (error)
    throw new CapabilityError(
      `Could not load narration for duration correction: ${error.message}`,
      true,
      "duration_lookup_failed",
    );
  return (data ?? []).filter((row) => row.current_generation_id) as SegmentRow[];
}

async function saveComposition(
  db: DB,
  compositionId: string,
  expectedRevision: number,
  composition: Composition,
  summary: string,
  source: "narration" | "creative" = "creative",
): Promise<number> {
  const saved = await updateCompositionSpec(db, compositionId, JSON.stringify(composition), {
    expectedRevision,
    source,
    summary,
  });
  return saved.revision;
}

/**
 * Detects duration drift against the target duration and configurable
 * tolerance and attempts one bounded correction before rendering:
 *  - too short: extend the final scene to the target;
 *  - too long with narration: regenerate the placed narration takes at a
 *    faster (provider-clamped) speed, reset scenes to the storyboard baseline
 *    and re-place the takes; the extra TTS usage is returned for budgeting;
 *  - too long without narration: compress scene durations proportionally.
 * The caller (render stage) refuses to render and fails non-retryably if the
 * composition is still outside tolerance after the attempt.
 */
export async function enforceDurationCompliance(
  db: DB,
  run: ProductionRunRecord,
  compositionId: string,
): Promise<DurationComplianceResult> {
  const policy = resolveDurationPolicy(run.brief);
  const record = await getComposition(db, compositionId);
  if (!record?.composition) {
    throw new CapabilityError(
      "The composition has validation errors.",
      false,
      "invalid_composition",
    );
  }
  const originalComposition = record.composition;
  const originalSeconds = compositionSeconds(originalComposition);
  const originalEvaluation = evaluateDuration(originalSeconds, policy);
  let revision: number | null = record.revision;

  const baseResult = (
    overrides: Partial<DurationComplianceResult> = {},
  ): DurationComplianceResult => ({
    ...originalEvaluation,
    toleranceSource: policy.source,
    originallyMeasuredSeconds: originalSeconds,
    correctionAttempted: false,
    correctionMethod: "none",
    correctionSucceeded: false,
    correctionNotes: [],
    usage: [],
    compositionRevision: revision,
    ...overrides,
  });

  if (originalEvaluation.withinTolerance) {
    return baseResult({ accepted: true });
  }
  const maxAttemptsRaw = Number(process.env.PRODUCTION_DURATION_MAX_CORRECTION_ATTEMPTS ?? "1");
  const maxAttempts = Number.isFinite(maxAttemptsRaw)
    ? Math.max(0, Math.min(2, Math.trunc(maxAttemptsRaw)))
    : 1;
  if (maxAttempts === 0) return baseResult({ correctionNotes: ["correction disabled"] });

  const tolerance = originalEvaluation.toleranceSeconds;
  const target = policy.targetSeconds;
  const notes: string[] = [];
  const usage: UsageRecord[] = [];

  if (originalSeconds < target - tolerance) {
    // Too short — pad the final scene to the target duration.
    const delta = target - originalSeconds;
    const last = originalComposition.scenes[originalComposition.scenes.length - 1];
    if (!last) return baseResult({ correctionNotes: ["no scenes to pad"] });
    const next = setSceneDurations(originalComposition, {
      [last.id]: last.durationInFrames / originalComposition.fps + delta,
    });
    revision = await saveComposition(
      db,
      compositionId,
      record.revision,
      next,
      `Pad final scene by ${delta.toFixed(2)}s for target duration`,
    );
    const updated = await getComposition(db, compositionId);
    if (!updated?.composition) {
      return baseResult({
        correctionAttempted: true,
        correctionMethod: "pad",
        correctionSucceeded: false,
        correctionNotes: ["composition became invalid after padding"],
        compositionRevision: revision,
      });
    }
    const actual = compositionSeconds(updated.composition);
    const evaluation = evaluateDuration(actual, policy);
    return {
      ...evaluation,
      toleranceSource: policy.source,
      originallyMeasuredSeconds: originalSeconds,
      correctionAttempted: true,
      correctionMethod: "pad",
      correctionSucceeded: evaluation.withinTolerance,
      correctionNotes: notes,
      usage,
      compositionRevision: revision,
    };
  }

  // Too long.
  const placedSegments = await loadPlacedNarrationSegments(db, compositionId, originalComposition);
  if (placedSegments.length > 0) {
    const speed = roundSeconds(correctionSpeedFactor(originalSeconds, target) * 100) / 100;
    if (speed <= 1.01) {
      return baseResult({ correctionNotes: ["no speed increase available"] });
    }
    notes.push(
      `Regenerating ${placedSegments.length} narration take(s) at ${speed}x to fit ${target}s.`,
    );
    for (const segment of placedSegments) {
      const settings =
        segment.settings && typeof segment.settings === "object"
          ? (segment.settings as Record<string, unknown>)
          : {};
      const { error: settingsError } = await db
        .from("narration_segments")
        .update({ settings: { ...settings, speed } })
        .eq("id", segment.id);
      if (settingsError) {
        return baseResult({
          correctionAttempted: true,
          correctionMethod: "narration_speed",
          correctionNotes: [
            `could not update speed for segment ${segment.id}: ${settingsError.message}`,
          ],
          usage,
        });
      }
    }
    let generatedCount = 0;
    for (const segment of placedSegments) {
      let costUsd: number | null = null;
      try {
        costUsd = await estimateUsageCost(db, {
          provider: segment.voice_provider,
          model: segment.model_id,
          unit: "characters",
          input: segment.script.length,
          output: 0,
        });
      } catch {
        costUsd = null;
      }
      usage.push({
        provider: segment.voice_provider,
        model: segment.model_id,
        operation: "audio.narration.duration_correction",
        unit: "characters",
        input: segment.script.length,
        output: 0,
        costUsd,
      });
      try {
        const outcome = await generateSegment(db, segment.id);
        if (outcome.status !== "succeeded") {
          notes.push(
            `Narration regeneration failed for segment ${segment.id}: ${outcome.error ?? outcome.code}`,
          );
          return baseResult({
            correctionAttempted: true,
            correctionMethod: "narration_speed",
            correctionSucceeded: false,
            correctionNotes: notes,
            usage,
            compositionRevision: revision,
          });
        }
        generatedCount += 1;
      } catch (error) {
        notes.push(
          `Narration regeneration failed for segment ${segment.id}: ${error instanceof Error ? error.message : "unknown error"}`,
        );
        return baseResult({
          correctionAttempted: true,
          correctionMethod: "narration_speed",
          correctionSucceeded: false,
          correctionNotes: notes,
          usage,
          compositionRevision: revision,
        });
      }
    }
    if (generatedCount === 0) {
      return baseResult({
        correctionAttempted: true,
        correctionMethod: "narration_speed",
        correctionNotes: notes,
        usage,
        compositionRevision: revision,
      });
    }

    // Reset the composition to the storyboard baseline (scaled to the target)
    // before re-placing the regenerated takes; this removes the earlier
    // narration-driven scene expansion and keeps images/layers intact.
    const storyboard = run.storyboard;
    const rawDurations: Record<string, number> = {};
    for (const scene of originalComposition.scenes) {
      const fromStoryboard = storyboard?.scenes.find((item) => item.id === scene.id);
      rawDurations[scene.id] = fromStoryboard
        ? sceneDurationSeconds(fromStoryboard)
        : scene.durationInFrames / originalComposition.fps;
    }
    const sum = Object.values(rawDurations).reduce((total, value) => total + value, 0);
    if (sum > 0 && target > 0) {
      for (const key of Object.keys(rawDurations)) {
        rawDurations[key] = (rawDurations[key]! * target) / sum;
      }
    }
    const reset = setSceneDurations(originalComposition, rawDurations);
    revision = await saveComposition(
      db,
      compositionId,
      record.revision,
      reset,
      "Reset scene durations before narration duration correction",
    );
    for (const segment of placedSegments) {
      await placeSegmentOnTimeline(db, {
        compositionId,
        segmentId: segment.id,
        fitScene: true,
        subtitles: true,
      });
    }
    const updated = await getComposition(db, compositionId);
    if (!updated?.composition) {
      return baseResult({
        correctionAttempted: true,
        correctionMethod: "narration_speed",
        correctionSucceeded: false,
        correctionNotes: [
          ...notes,
          "composition became invalid after narration duration correction",
        ],
        usage,
        compositionRevision: revision,
      });
    }
    const actual = compositionSeconds(updated.composition);
    const evaluation = evaluateDuration(actual, policy);
    notes.push(`After ${speed}x narration regeneration the composition is ${actual}s.`);
    return {
      ...evaluation,
      toleranceSource: policy.source,
      originallyMeasuredSeconds: originalSeconds,
      correctionAttempted: true,
      correctionMethod: "narration_speed",
      correctionSucceeded: evaluation.withinTolerance,
      correctionNotes: notes,
      usage,
      compositionRevision: revision,
    };
  }

  // Too long without narration — compress all scene durations proportionally.
  const factor = target / originalSeconds;
  const compressed: Record<string, number> = {};
  for (const scene of originalComposition.scenes) {
    compressed[scene.id] = (scene.durationInFrames / originalComposition.fps) * factor;
  }
  const next = setSceneDurations(originalComposition, compressed);
  revision = await saveComposition(
    db,
    compositionId,
    record.revision,
    next,
    `Compress scenes to ${target}s target duration`,
  );
  const updated = await getComposition(db, compositionId);
  if (!updated?.composition) {
    return baseResult({
      correctionAttempted: true,
      correctionMethod: "compress",
      correctionSucceeded: false,
      correctionNotes: ["composition became invalid after compression"],
      usage,
      compositionRevision: revision,
    });
  }
  const actual = compositionSeconds(updated.composition);
  const evaluation = evaluateDuration(actual, policy);
  notes.push(`Compressed composition from ${originalSeconds}s to ${actual}s.`);
  return {
    ...evaluation,
    toleranceSource: policy.source,
    originallyMeasuredSeconds: originalSeconds,
    correctionAttempted: true,
    correctionMethod: "compress",
    correctionSucceeded: evaluation.withinTolerance,
    correctionNotes: notes,
    usage,
    compositionRevision: revision,
  };
}
