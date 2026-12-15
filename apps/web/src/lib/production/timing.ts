/**
 * Production timing intelligence (Wave 1.3) — pure, deterministic, unit-testable.
 *
 * Why this exists: narration is written before TTS, but the real audio can be
 * longer than estimated. `placeTakeOnComposition` grows a scene to narration +
 * padding, which can silently push a 10s target production far past its target
 * (the original incident: narration expanded a 10s plan to 23.667s while an AAC
 * stream was attached). This module makes the timing budget explicit at every
 * stage:
 *
 *  - pre-TTS (planner): estimate narration, compute spoken-word budgets, and
 *    allocate scene durations that reach the composition target;
 *  - post-TTS (narration capability): reconcile scene frames with the actual
 *    durations and refuse an overrun instead of clipping or compressing audio;
 *  - QA/reporting: produce one timing report that separates planned vs actual
 *    vs final durations and never claims an unmeasured result is within target.
 *
 * Composition timing model (matches `@imagineer/video-core`):
 *   composition seconds = sum(scene durations) - sum(transition overlaps)
 * A scene whose `transitionIn` is not a cut overlaps the previous scene's tail.
 * Narration starts `leadInSeconds` (default 0.25s) after its scene starts, and
 * `scenePaddingSeconds` (default 0.5s, matching voice `fitScene`) of tail room
 * is reserved after the narration inside the scene. The first scene's
 * `transitionIn` is ignored because there is no previous scene to overlap.
 *
 * Thresholds at a glance:
 *  - narration estimate: words / wordsPerSecond (default 2.5)
 *      + sentence end * 0.25s + clause pause * 0.08s, rounded to 0.01s,
 *      minimum 0.5s for non-empty text (0 for empty);
 *  - transition overlap: non-cut => min(24, round(fps * 0.5)) frames
 *      (15 frames at 30fps, 12 at 24fps, 24 at 60fps); cut/none/""/null => 0;
 *  - minimum scene: 2s by default (ceil(minSceneSeconds * fps) frames);
 *  - feasibility at planning time (`allocateSceneDurations.fitsBudget`):
 *      estimated narration fits the target speech budget
 *      (target + overlaps - (leadIn + padding) * sceneCount); the target is
 *      used without tolerance — a narration that only fits target+tolerance is
 *      reported as not fitting the planning budget;
 *  - feasibility after TTS (`reconcileCompositionTiming.feasible`):
 *      minimum feasible composition <= target + tolerance; strictly beyond
 *      target + tolerance is an overrun that must be rejected, never clipped;
 *  - `timingReport`: within_target when |final - target| <= 1e-6s,
 *      within_tolerance when |final - target| <= tolerance (+1e-6s), overrun
 *      otherwise, unknown when neither final composition nor final video is
 *      known. "final" prefers the measured final video over final composition.
 *
 * No `server-only` import: this module is safe to import from planner,
 * capabilities, QA, API routes and Vitest.
 */

export interface TimingSceneInput {
  title?: string;
  narration: string;
  transitionIn?: string | null;
}

export interface TimingOptions {
  targetSeconds: number;
  toleranceSeconds: number;
  /** Frames per second. Default 30. */
  fps?: number;
  /** Spoken words per second used by the narration estimator. Default 2.5. */
  wordsPerSecond?: number;
  /** Pause counted for each sentence end. Default 0.25s. */
  sentencePauseSeconds?: number;
  /** Pause counted for each comma/semicolon/colon clause break. Default 0.08s. */
  clausePauseSeconds?: number;
  /** Post-narration tail padding reserved inside every scene. Default 0.5s. */
  scenePaddingSeconds?: number;
  /** Lead-in before narration starts inside a scene. Default 0.25s. */
  leadInSeconds?: number;
  /** Minimum scene length. Default 2s. */
  minSceneSeconds?: number;
  /**
   * Override the overlap (in frames) used for every non-cut transition.
   * Default: computed per transition as min(24, round(fps * 0.5)); cut/none
   * transitions always stay at 0.
   */
  transitionOverlapFrames?: number;
}

/** Defaults for every TimingOptions field (fps, rate and pause configuration). */
export const TIMING_DEFAULTS = {
  fps: 30,
  wordsPerSecond: 2.5,
  sentencePauseSeconds: 0.25,
  clausePauseSeconds: 0.08,
  scenePaddingSeconds: 0.5,
  leadInSeconds: 0.25,
  minSceneSeconds: 2,
  maxTransitionOverlapFrames: 24,
  transitionOverlapFraction: 0.5,
  /** Shortest estimate for any non-empty text. */
  minNarrationSeconds: 0.5,
} as const;

/** Options for `estimateNarrationSeconds`. */
export interface NarrationEstimateOptions {
  wordsPerSecond?: number;
  sentencePauseSeconds?: number;
  clausePauseSeconds?: number;
}

/** Result of `wordBudgets`. */
export interface WordBudgetsResult {
  /** Maximum spoken words that fit the speech budget (integer, >= 0). */
  totalWords: number;
  /** Per-scene integer word budgets; sum equals totalWords. */
  perSceneWords: number[];
  /** Seconds available for narration speech (words + pauses) inside the target. */
  speechBudgetSeconds: number;
  /** Estimated narration time for the supplied scenes (sum of per-scene estimates). */
  estimatedNarrationSeconds: number;
  /** True when the estimated narration fits the speech budget (target, not tolerance). */
  fitsBudget: boolean;
}

/** Result of `allocateSceneDurations`. */
export interface SceneDurationAllocation {
  /** Planned scene durations in seconds (frames / fps). */
  sceneDurationsSeconds: number[];
  /** Planned scene durations as whole frames; every scene >= its minimum. */
  sceneDurationsFrames: number[];
  /** Per-scene narration estimate in seconds (each rounded to 0.01s). */
  estimatedNarrationSecondsByScene: number[];
  /** Sum of the per-scene narration estimates (rounded to 0.01s). */
  estimatedNarrationSeconds: number;
  /** Speech budget available for all scenes inside the target. */
  speechBudgetSeconds: number;
  /** Planned composition duration = (sum frames - transition overlaps) / fps. */
  plannedCompositionSeconds: number;
  /** Sum of the allocated scene frames (includes transition overlap frames). */
  totalSceneFrames: number;
  /**
   * True when the estimated narration fits the target speech budget. Frame
   * rounding can still make the planned composition exceed the target by less
   * than a frame per scene in a boundary case; that is not an overrun.
   */
  fitsBudget: boolean;
  /**
   * Positive when the narration minimum cannot fit the target budget. Measured
   * against the target (no tolerance): planned composition - target when
   * infeasible, otherwise 0.
   */
  overrunSeconds: number;
}

export interface ReconcileCompositionTimingInput {
  /** Current scene durations in frames (whole frames). */
  sceneDurationsFrames: number[];
  /** Measured narration duration per scene in seconds (0 for silent scenes). */
  actualNarrationSecondsByScene: number[];
  /**
   * Transition overlaps in frames. Scene-aligned arrays (one entry per scene,
   * index 0 ignored) and transition-aligned arrays (one entry per transition,
   * length sceneCount - 1) are both accepted. Omitted => no overlaps.
   */
  transitionOverlapFrames?: number[];
  targetSeconds: number;
  toleranceSeconds: number;
  fps?: number;
  scenePaddingSeconds?: number;
  leadInSeconds?: number;
  /** Minimum scene length in frames. Default: 2s * fps (rounded, at least 1 frame). */
  minSceneFrames?: number;
}

export interface ReconcileCompositionTimingResult {
  /** Final scene durations in frames (minimum feasible or target-fitted; never below narration minimum). */
  sceneDurationsFrames: number[];
  /** Final composition duration = (sum frames - overlaps) / fps. */
  compositionSeconds: number;
  /** Smallest composition the actual narration allows = (sum minimum frames - overlaps) / fps. */
  minFeasibleSeconds: number;
  targetSeconds: number;
  toleranceSeconds: number;
  /** compositionSeconds - targetSeconds (positive = too long). */
  deviationSeconds: number;
  /** |composition - target| <= tolerance (always false when infeasible). */
  withinTolerance: boolean;
  /** False when minFeasible > target + tolerance; the minimum frames are still returned. */
  feasible: boolean;
  /**
   * Positive only when infeasible: minFeasibleSeconds - (targetSeconds + toleranceSeconds),
   * i.e. how far beyond the allowed tolerance the narration forces the composition.
   */
  overrunSeconds: number;
  /** Per-scene frame delta vs the input scene durations. */
  adjustedFrames: number[];
  /** Human-readable explanation of which branch was taken. */
  reason: string;
}

export interface TimingReportInput {
  targetSeconds: number;
  toleranceSeconds: number;
  estimatedNarrationSeconds: number;
  actualNarrationSeconds: number | null;
  plannedCompositionSeconds: number;
  finalCompositionSeconds: number | null;
  finalVideoSeconds: number | null;
  /** Optional scene durations (only used for the summary's scene count). */
  sceneDurationsSeconds?: number[];
}

export type TimingStatus = "within_target" | "within_tolerance" | "overrun" | "unknown";

export interface TimingReportResult {
  targetSeconds: number;
  toleranceSeconds: number;
  estimatedNarrationSeconds: number;
  actualNarrationSeconds: number | null;
  plannedCompositionSeconds: number;
  finalCompositionSeconds: number | null;
  finalVideoSeconds: number | null;
  /** planned composition - target (positive = planned too long). */
  plannedDeviationSeconds: number;
  /** actual narration - target (positive = narration longer than the target). Null when actual is unknown. */
  actualDeviationSeconds: number | null;
  /** final duration - target. "final" prefers finalVideoSeconds, then finalCompositionSeconds. Null when neither is known. */
  finalDeviationSeconds: number | null;
  /** Null when timing is unknown (no final duration measured); never true for unknown data. */
  withinTolerance: boolean | null;
  status: TimingStatus;
  /** Human-readable summary with seconds; `unknown` summaries never claim the result is within target. */
  summary: string;
}

// ─── Internal constants ─────────────────────────────────────────────────────

const DEFAULT_FPS: number = TIMING_DEFAULTS.fps;
const DEFAULT_WORDS_PER_SECOND = TIMING_DEFAULTS.wordsPerSecond;
const DEFAULT_SENTENCE_PAUSE_SECONDS = TIMING_DEFAULTS.sentencePauseSeconds;
const DEFAULT_CLAUSE_PAUSE_SECONDS = TIMING_DEFAULTS.clausePauseSeconds;
const DEFAULT_SCENE_PADDING_SECONDS = TIMING_DEFAULTS.scenePaddingSeconds;
const DEFAULT_LEAD_IN_SECONDS = TIMING_DEFAULTS.leadInSeconds;
const DEFAULT_MIN_SCENE_SECONDS = TIMING_DEFAULTS.minSceneSeconds;
const MAX_TRANSITION_OVERLAP_FRAMES = TIMING_DEFAULTS.maxTransitionOverlapFrames;
const TRANSITION_OVERLAP_FRACTION = TIMING_DEFAULTS.transitionOverlapFraction;
const MIN_NARRATION_SECONDS = TIMING_DEFAULTS.minNarrationSeconds;

/** Comparison tolerance for seconds/feasibility thresholds (avoids float noise at exact boundaries). */
const EPSILON = 1e-6;
/** |final - target| at or below this counts as exactly on target. */
const TARGET_EPSILON_SECONDS = 1e-6;

const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/**
 * Spoken-word token: letters/digits, optionally joined by apostrophes/hyphens
 * (contractions, "state-of-the-art") or by `.`/`,` between digits ("3.2",
 * "1,200"). Punctuation-only tokens are not words.
 */
const SPOKEN_WORD = /[\p{L}\p{N}]+(?:(?:['’\u2010-\u2015-][\p{L}\p{N}]+)|(?:[.,][\p{N}]+))*/gu;

/** Sentence terminators; runs such as "..." or "?!" count once. Full-width CJK marks included. */
const SENTENCE_PUNCTUATION = new Set([".", "?", "!", "。", "！", "？", "…"]);
/** Clause pauses: comma, semicolon, colon (ASCII + full-width) and the enumeration comma. */
const CLAUSE_PUNCTUATION = new Set([",", ";", ":", "，", "；", "：", "、"]);
/** A line ending in terminal punctuation (optionally followed by a closing quote/bracket). */
const TERMINAL_SENTENCE_PUNCTUATION = /[.?!。！？…]["'”’»)\]]*$/;

/** Transition names that create no overlap. */
const ZERO_OVERLAP_TRANSITIONS = new Set([
  "cut",
  "none",
  "off",
  "hard-cut",
  "hard_cut",
  "no-transition",
  "no_transition",
]);

// ─── Small numeric helpers ──────────────────────────────────────────────────

function isAsciiDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteNonNegative(value: unknown, fallback: number): number {
  return isFiniteNumber(value) && value >= 0 ? value : fallback;
}

function positiveFinite(value: unknown, fallback: number): number {
  return isFiniteNumber(value) && value > 0 ? value : fallback;
}

function sanitizeFps(fps: unknown): number {
  return positiveFinite(fps, DEFAULT_FPS);
}

/** Rounds a narration estimate to the nearest 0.01s (half up, bias guards float dust). */
function roundNarrationSeconds(value: number): number {
  return Math.round((value + 1e-9) * 100) / 100;
}

function sumNumbers(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

// ─── Narration estimation ───────────────────────────────────────────────────

/**
 * Counts spoken words in narration text.
 *
 * Rules:
 *  - runs of letters/digits joined by apostrophes/hyphens count as one word
 *    ("don't", "state-of-the-art"); decimal/thousand separators inside numbers
 *    do not split a word ("3.2", "1,200");
 *  - punctuation-only tokens, symbols and emoji are not words;
 *  - CJK characters (Han, Hiragana, Katakana, Hangul) are not space-separated,
 *    so each CJK character counts as one "word" (keeps non-Latin narration from
 *    being estimated at almost zero time). Latin words in mixed text still
 *    count normally.
 */
export function countSpokenWords(text: string): number {
  if (typeof text !== "string" || text.length === 0) return 0;
  const cjkCount = text.match(CJK_CHARACTER)?.length ?? 0;
  const withoutCjk = text.replace(CJK_CHARACTER, " ");
  const wordCount = withoutCjk.match(SPOKEN_WORD)?.length ?? 0;
  return cjkCount + wordCount;
}

/**
 * Counts sentence ends: terminal punctuation runs (".", "?", "!", "…", plus
 * full-width CJK equivalents) and line breaks whose preceding line does not
 * already end in terminal punctuation. Decimal dots ("3.2") are ignored.
 * Every counted sentence end earns one sentence pause (including the final
 * sentence: TTS usually leaves a small tail, and over-estimating protects the
 * duration budget). A run of terminators ("...", "?!", "!!!") counts once.
 */
function countSentenceEnds(text: string): number {
  let ends = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (!SENTENCE_PUNCTUATION.has(char)) continue;
    const previous = index > 0 ? text.charAt(index - 1) : "";
    const next = index + 1 < text.length ? text.charAt(index + 1) : "";
    // "3.2", "v2.0": dots between digits are not sentence ends.
    if (char === "." && isAsciiDigit(previous) && isAsciiDigit(next)) continue;
    // A run of terminal punctuation counts once.
    if (SENTENCE_PUNCTUATION.has(previous)) continue;
    ends += 1;
  }
  // Line breaks that are not already a sentence end (e.g. titles, bullet lines).
  const trimmedEnd = text.replace(/\s+$/u, "");
  const lines = trimmedEnd.split(/\r\n|\r|\n/u);
  for (let index = 0; index < lines.length - 1; index += 1) {
    const line = (lines[index] ?? "").trim();
    if (!line) continue;
    if (TERMINAL_SENTENCE_PUNCTUATION.test(line)) continue;
    ends += 1;
  }
  return ends;
}

/**
 * Counts clause pauses: comma/semicolon/colon runs (plus full-width CJK
 * equivalents) count once per run. Thousands separators and times ("1,200",
 * "10:30") are ignored. Commas between digits never count.
 */
function countClausePauses(text: string): number {
  let pauses = 0;
  let inRun = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (CLAUSE_PUNCTUATION.has(char)) {
      const previous = index > 0 ? text.charAt(index - 1) : "";
      const next = index + 1 < text.length ? text.charAt(index + 1) : "";
      if ((char === "," || char === ":") && isAsciiDigit(previous) && isAsciiDigit(next)) {
        inRun = false;
        continue;
      }
      if (!inRun) {
        pauses += 1;
        inRun = true;
      }
      // Spaces keep the run open so ", ," counts as one clause break.
    } else if (char !== " " && char !== "\t") {
      inRun = false;
    }
  }
  return pauses;
}

/**
 * Estimates narration duration: words / wordsPerSecond + sentence pauses +
 * clause pauses. Rounded to 0.01s. Empty/whitespace-only text => 0. Any
 * non-empty text => at least 0.5s. Invalid options fall back to the defaults.
 *
 * @example estimateNarrationSeconds("Hello, world!") // 0.8 + 0.25 + 0.08 = 1.13
 */
export function estimateNarrationSeconds(
  text: string,
  opts: NarrationEstimateOptions = {},
): number {
  if (typeof text !== "string") return 0;
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  const source = (opts && typeof opts === "object" ? opts : {}) as NarrationEstimateOptions;
  const wordsPerSecond = positiveFinite(source.wordsPerSecond, DEFAULT_WORDS_PER_SECOND);
  const sentencePauseSeconds = finiteNonNegative(
    source.sentencePauseSeconds,
    DEFAULT_SENTENCE_PAUSE_SECONDS,
  );
  const clausePauseSeconds = finiteNonNegative(
    source.clausePauseSeconds,
    DEFAULT_CLAUSE_PAUSE_SECONDS,
  );
  const spokenSeconds = countSpokenWords(text) / wordsPerSecond;
  const pauseSeconds =
    countSentenceEnds(text) * sentencePauseSeconds + countClausePauses(text) * clausePauseSeconds;
  const estimate = roundNarrationSeconds(spokenSeconds + pauseSeconds);
  return Math.max(MIN_NARRATION_SECONDS, estimate);
}

// ─── Transitions ────────────────────────────────────────────────────────────

/** Default overlap frames for a non-cut transition: min(24, round(fps * 0.5)). */
function defaultOverlapFrames(fps: number): number {
  return Math.max(
    0,
    Math.min(MAX_TRANSITION_OVERLAP_FRAMES, Math.round(fps * TRANSITION_OVERLAP_FRACTION)),
  );
}

/**
 * Frames a scene's incoming transition overlaps the previous scene.
 * `cut`, `none`, empty, null and undefined => 0 (no overlap). Every other
 * transition (fade/slide/wipe/zoom/unknown) => min(24, round(fps * 0.5)), which
 * matches the composition builder (`Math.min(24, Math.round(fps * 0.5))`).
 * This is a per-transition calculation; callers that sum across scenes must
 * ignore the first scene (see `transitionOverlapsSeconds`).
 */
export function transitionOverlapFrames(
  transitionIn: string | null | undefined,
  fps = DEFAULT_FPS,
): number {
  if (transitionIn === null || transitionIn === undefined) return 0;
  const normalized = String(transitionIn).trim().toLowerCase();
  if (normalized.length === 0 || ZERO_OVERLAP_TRANSITIONS.has(normalized)) return 0;
  return defaultOverlapFrames(sanitizeFps(fps));
}

/** Overlap frames for one scene, honoring the TimingOptions override (cut stays 0). */
function overlapFramesFor(
  transitionIn: string | null | undefined,
  fps: number,
  overrideFrames: number | null,
): number {
  const base = transitionOverlapFrames(transitionIn, fps);
  if (base === 0) return 0;
  return overrideFrames === null ? base : overrideFrames;
}

/** Sums per-scene overlap frames for scenes after the first, honoring an override. */
function sumOverlapFrames(
  scenes: readonly TimingSceneInput[],
  fps: number,
  overrideFrames: number | null,
): number {
  let frames = 0;
  for (let index = 0; index < scenes.length; index += 1) {
    if (index === 0) continue; // the first scene has no incoming transition
    frames += overlapFramesFor(scenes[index]?.transitionIn, fps, overrideFrames);
  }
  return frames;
}

/**
 * Total overlap seconds contributed by transitions between scenes. The first
 * scene's `transitionIn` is ignored (there is no previous scene to overlap),
 * matching the composition timeline.
 */
export function transitionOverlapsSeconds(
  scenes: TimingSceneInput[],
  fps = DEFAULT_FPS,
): number {
  const safeFps = sanitizeFps(fps);
  const list = Array.isArray(scenes) ? scenes : [];
  return sumOverlapFrames(list, safeFps, null) / safeFps;
}

// ─── Options and budget helpers ─────────────────────────────────────────────

interface ResolvedTimingOptions {
  targetSeconds: number;
  toleranceSeconds: number;
  fps: number;
  wordsPerSecond: number;
  sentencePauseSeconds: number;
  clausePauseSeconds: number;
  scenePaddingSeconds: number;
  leadInSeconds: number;
  minSceneSeconds: number;
  transitionOverlapOverride: number | null;
}

function resolveOptions(opts: TimingOptions | undefined): ResolvedTimingOptions {
  const source = (opts && typeof opts === "object" ? opts : {}) as Partial<TimingOptions>;
  const override = source.transitionOverlapFrames;
  return {
    targetSeconds: finiteNonNegative(source.targetSeconds, 0),
    toleranceSeconds: finiteNonNegative(source.toleranceSeconds, 0),
    fps: sanitizeFps(source.fps),
    wordsPerSecond: positiveFinite(source.wordsPerSecond, DEFAULT_WORDS_PER_SECOND),
    sentencePauseSeconds: finiteNonNegative(
      source.sentencePauseSeconds,
      DEFAULT_SENTENCE_PAUSE_SECONDS,
    ),
    clausePauseSeconds: finiteNonNegative(source.clausePauseSeconds, DEFAULT_CLAUSE_PAUSE_SECONDS),
    scenePaddingSeconds: finiteNonNegative(
      source.scenePaddingSeconds,
      DEFAULT_SCENE_PADDING_SECONDS,
    ),
    leadInSeconds: finiteNonNegative(source.leadInSeconds, DEFAULT_LEAD_IN_SECONDS),
    minSceneSeconds: positiveFinite(source.minSceneSeconds, DEFAULT_MIN_SCENE_SECONDS),
    transitionOverlapOverride: isFiniteNumber(override)
      ? Math.max(0, Math.round(override))
      : null,
  };
}

/** Seconds of narration speech the target allows for all scenes. */
function speechCapacityForScenes(
  scenes: readonly TimingSceneInput[],
  resolved: ResolvedTimingOptions,
): number {
  const count = scenes.length;
  if (count === 0) return 0;
  const overlapsSeconds =
    sumOverlapFrames(scenes, resolved.fps, resolved.transitionOverlapOverride) / resolved.fps;
  const overheadSeconds = (resolved.leadInSeconds + resolved.scenePaddingSeconds) * count;
  return Math.max(0, resolved.targetSeconds + overlapsSeconds - overheadSeconds);
}

/** Per-scene narration estimates (each rounded to 0.01s by the estimator). */
function sceneEstimates(
  scenes: readonly TimingSceneInput[],
  resolved: ResolvedTimingOptions,
): number[] {
  const estimateOptions: NarrationEstimateOptions = {
    wordsPerSecond: resolved.wordsPerSecond,
    sentencePauseSeconds: resolved.sentencePauseSeconds,
    clausePauseSeconds: resolved.clausePauseSeconds,
  };
  return scenes.map((scene) =>
    estimateNarrationSeconds(typeof scene?.narration === "string" ? scene.narration : "", estimateOptions),
  );
}

/** Splits an integer total across weights with largest-remainder rounding; sum is preserved exactly. */
function distributeIntegerTotal(total: number, weights: readonly number[]): number[] {
  const count = weights.length;
  if (count === 0) return [];
  const safeTotal = Math.max(0, Math.round(total));
  if (safeTotal === 0) return new Array<number>(count).fill(0);
  const safeWeights = weights.map((weight) => (isFiniteNumber(weight) && weight > 0 ? weight : 0));
  const weightSum = sumNumbers(safeWeights);
  if (!(weightSum > 0)) {
    // No usable weights: even split, remainder to the earliest scenes.
    const base = Math.floor(safeTotal / count);
    const remainder = safeTotal - base * count;
    return safeWeights.map((_, index) => base + (index < remainder ? 1 : 0));
  }
  const ideals = safeWeights.map((weight) => (safeTotal * weight) / weightSum);
  const allocated = ideals.map((value) => Math.floor(value + 1e-9));
  let remaining = safeTotal - sumNumbers(allocated);
  const order = ideals
    .map((value, index) => ({ index, fraction: value - (allocated[index] ?? 0) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  const result = allocated.slice();
  let place = 0;
  while (remaining > 0) {
    // The fractional parts sum to `remaining` (< count), so each scene gets at most one
    // extra frame; the modulo also keeps the sum exact if float dust ever inflates it.
    const target = order[place % count]?.index ?? 0;
    result[target] = (result[target] ?? 0) + 1;
    remaining -= 1;
    place += 1;
  }
  return result;
}

function minSceneFramesFor(minSceneSeconds: number, fps: number): number {
  return Math.max(1, Math.ceil(minSceneSeconds * fps - EPSILON));
}

// ─── Pre-TTS planning ───────────────────────────────────────────────────────

/**
 * Seconds available for narration speech at the target composition length:
 *
 *   targetSeconds + transition overlaps - (leadIn + padding) * sceneCount
 *
 * clamped at 0. When only the scene count is known, every transition is
 * assumed to be non-cut (or uses `opts.transitionOverlapFrames` when set);
 * `wordBudgets`/`allocateSceneDurations` use each scene's actual `transitionIn`
 * and are therefore at least as generous when some transitions are cuts.
 */
export function sceneSpeechCapacitySeconds(sceneCount: number, opts: TimingOptions): number {
  const resolved = resolveOptions(opts);
  const count = Math.max(0, Math.floor(finiteNonNegative(sceneCount, 0)));
  if (count === 0) return 0;
  const overlapFrames =
    resolved.transitionOverlapOverride ?? defaultOverlapFrames(resolved.fps);
  const overlapsSeconds = (Math.max(0, count - 1) * overlapFrames) / resolved.fps;
  const overheadSeconds = (resolved.leadInSeconds + resolved.scenePaddingSeconds) * count;
  return Math.max(0, resolved.targetSeconds + overlapsSeconds - overheadSeconds);
}

/**
 * Spoken-word budgets for the supplied scenes.
 *
 * `totalWords = floor(speechBudgetSeconds * wordsPerSecond)` (pauses are not
 * counted as words, so leave margin for punctuation). `perSceneWords` splits
 * that total across scenes in proportion to each scene's minimum feasible
 * duration (`max(minSceneSeconds, leadIn + estimated narration + padding)`) using
 * deterministic largest-remainder rounding (ties go to the earlier scene), so
 * word-heavy scenes receive a proportionally larger allowance while every
 * budget stays a non-negative integer summing to `totalWords`. When all scenes
 * are equal (e.g. no narration yet) the split is as even as possible.
 *
 * `fitsBudget` compares the estimated narration (including pauses) with the
 * speech budget in seconds at the target (tolerance is not applied here).
 * The budgets are guidance for pre-TTS rewriting; post-TTS feasibility is
 * decided by `reconcileCompositionTiming`.
 */
export function wordBudgets(scenes: TimingSceneInput[], opts: TimingOptions): WordBudgetsResult {
  const list = Array.isArray(scenes) ? scenes : [];
  const resolved = resolveOptions(opts);
  const estimates = sceneEstimates(list, resolved);
  const estimatedNarrationSeconds = roundNarrationSeconds(sumNumbers(estimates));
  const speechBudgetSeconds = speechCapacityForScenes(list, resolved);
  const totalWords = Math.floor(speechBudgetSeconds * resolved.wordsPerSecond + 1e-9);
  const weights = estimates.map((estimate) =>
    Math.max(
      resolved.minSceneSeconds,
      resolved.leadInSeconds + estimate + resolved.scenePaddingSeconds,
    ),
  );
  const perSceneWords = distributeIntegerTotal(totalWords, weights);
  const fitsBudget =
    list.length === 0
      ? true
      : estimatedNarrationSeconds <= speechBudgetSeconds + EPSILON;
  return {
    totalWords,
    perSceneWords,
    speechBudgetSeconds,
    estimatedNarrationSeconds,
    fitsBudget,
  };
}

/**
 * Allocates scene durations that hit the target composition while keeping
 * every scene long enough for its estimated narration.
 *
 * - Minimum scene frames = max(ceil(minSceneSeconds * fps), ceil((leadIn + estimate + padding) * fps)).
 * - Desired total scene frames = round(targetSeconds * fps) + total transition overlap frames,
 *   so the composition (sum - overlaps) lands on the target.
 * - When feasible, the frames above the minimums are distributed in proportion
 *   to each scene's minimum frames (largest-remainder rounding, ties to the
 *   earlier scene): equal minimums get an even split, proportionally longer
 *   scenes get proportionally more, and the frame total is conserved exactly.
 * - When the estimated narration cannot fit the target budget (`fitsBudget`
 *   false), the minimum feasible frames are returned unchanged — durations are
 *   never clipped or compressed below narration + lead-in + padding. In that
 *   case plannedCompositionSeconds exceeds the target and `overrunSeconds` is
 *   positive (planned composition - target). If whole-frame ceilings make the
 *   plan miss the target by less than a frame per scene while the narration
 *   fits the seconds budget, the minimum frames are still used and the plan is
 *   not treated as an overrun (`fitsBudget` true, overrunSeconds 0).
 * - `fitsBudget` is evaluated in seconds against the target (no tolerance).
 *   A narration that fits only target + tolerance is still "not fitting" the
 *   planning budget here; the tolerance is applied post-TTS by
 *   `reconcileCompositionTiming`.
 */
export function allocateSceneDurations(
  scenes: TimingSceneInput[],
  opts: TimingOptions,
): SceneDurationAllocation {
  const list = Array.isArray(scenes) ? scenes : [];
  const resolved = resolveOptions(opts);
  const { fps } = resolved;
  const count = list.length;

  const estimates = sceneEstimates(list, resolved);
  const estimatedNarrationSeconds = roundNarrationSeconds(sumNumbers(estimates));
  const speechBudgetSeconds = speechCapacityForScenes(list, resolved);

  const overlapFrames = list.map((scene, index) =>
    index === 0 ? 0 : overlapFramesFor(scene?.transitionIn, fps, resolved.transitionOverlapOverride),
  );
  const totalOverlapFrames = sumNumbers(overlapFrames);
  const targetFrames = Math.max(0, Math.round(resolved.targetSeconds * fps));
  const desiredTotalFrames = targetFrames + totalOverlapFrames;

  const minSceneFrames = minSceneFramesFor(resolved.minSceneSeconds, fps);
  const overheadSeconds = resolved.leadInSeconds + resolved.scenePaddingSeconds;
  const minimumFrames = estimates.map((estimate) =>
    Math.max(
      minSceneFrames,
      Math.ceil((overheadSeconds + estimate) * fps - EPSILON),
    ),
  );
  const minimumTotalFrames = sumNumbers(minimumFrames);

  let sceneDurationsFrames: number[];
  if (count === 0) {
    sceneDurationsFrames = [];
  } else if (minimumTotalFrames > desiredTotalFrames) {
    sceneDurationsFrames = minimumFrames.slice();
  } else {
    sceneDurationsFrames = distributeIntegerTotal(desiredTotalFrames, minimumFrames);
  }

  const totalSceneFrames = sumNumbers(sceneDurationsFrames);
  const plannedCompositionFrames = Math.max(0, totalSceneFrames - totalOverlapFrames);
  const plannedCompositionSeconds = plannedCompositionFrames / fps;
  const fitsBudget =
    count === 0 ? true : estimatedNarrationSeconds <= speechBudgetSeconds + EPSILON;
  const overrunSeconds = fitsBudget
    ? 0
    : Math.max(0, plannedCompositionSeconds - resolved.targetSeconds);

  return {
    sceneDurationsSeconds: sceneDurationsFrames.map((frames) => frames / fps),
    sceneDurationsFrames,
    estimatedNarrationSecondsByScene: estimates,
    estimatedNarrationSeconds,
    speechBudgetSeconds,
    plannedCompositionSeconds,
    totalSceneFrames,
    fitsBudget,
    overrunSeconds,
  };
}

// ─── Post-TTS reconciliation ────────────────────────────────────────────────

/**
 * Normalizes transition overlap frames to a scene-aligned array. Accepts
 * scene-aligned input (length = sceneCount, index 0 ignored because a first
 * scene has no incoming transition) or transition-aligned input
 * (length = sceneCount - 1, one entry per transition between consecutive
 * scenes). Entries are rounded to non-negative whole frames; missing/NaN
 * entries count as 0.
 */
function resolveSceneOverlaps(
  provided: number[] | undefined,
  sceneCount: number,
): number[] {
  const overlaps = new Array<number>(sceneCount).fill(0);
  if (sceneCount <= 0 || !Array.isArray(provided) || provided.length === 0) return overlaps;
  const clean = provided.map((value) =>
    Math.max(0, Math.round(finiteNonNegative(value, 0))),
  );
  if (sceneCount > 1 && clean.length === sceneCount - 1) {
    // Transition-aligned: overlaps[i] belongs to the transition before scene i+1.
    for (let index = 1; index < sceneCount; index += 1) {
      overlaps[index] = clean[index - 1] ?? 0;
    }
    return overlaps;
  }
  // Scene-aligned (or unrecognized length): index i is scene i's transitionIn.
  for (let index = 1; index < sceneCount; index += 1) {
    overlaps[index] = clean[index] ?? 0;
  }
  return overlaps;
}

/**
 * Reconciles scene durations with the narration durations TTS actually
 * produced. Never truncates narration, never shrinks a scene below its
 * minimum, and never silently compresses audio.
 *
 * Frames model (all integers):
 *   minSceneFrames_i = max(minSceneFrames, ceil((leadIn + actual_i + padding) * fps))
 *   minFeasibleSeconds = (sum(minSceneFrames_i) - totalOverlapFrames) / fps
 *   targetFrames = round(targetSeconds * fps)
 *
 * Decision branches:
 *  1. minFeasibleSeconds > target + tolerance (+1e-6s): `feasible` false. Return
 *     the minimum frames unchanged, `overrunSeconds = minFeasible - (target +
 *     tolerance)`, `withinTolerance` false, and a reason explaining that
 *     narration was not clipped. (Callers reject this; they must not clip.)
 *  2. minFeasibleSeconds <= target: `feasible` true. Fit to the target: total
 *     scene frames = targetFrames + overlaps, with the extra frames distributed
 *     in proportion to each scene's minimum frames (largest-remainder rounding,
 *     ties to the earlier scene). Composition lands on targetFrames / fps.
 *  3. target < minFeasibleSeconds <= target + tolerance: `feasible` true. Accept
 *     the minimum frames with zero extra frames; composition = minFeasibleSeconds
 *     (within tolerance).
 *
 * `withinTolerance` is recomputed from the final composition
 * (|compositionSeconds - targetSeconds| <= tolerance + 1e-6s) so branch 2 with
 * a non-frame-aligned target and a very small tolerance can still be reported
 * honestly. `overrunSeconds` is positive only when infeasible.
 *
 * Overlap arrays: scene-aligned or transition-aligned (see input docs); when
 * omitted, no overlaps are assumed. Overlaps are expected to be valid for the
 * resulting scene lengths (the composition schema requires each transition to
 * be no longer than either adjacent scene).
 */
export function reconcileCompositionTiming(
  input: ReconcileCompositionTimingInput,
): ReconcileCompositionTimingResult {
  const source = (input && typeof input === "object" ? input : {}) as Partial<ReconcileCompositionTimingInput>;
  const targetSeconds = finiteNonNegative(source.targetSeconds, 0);
  const toleranceSeconds = finiteNonNegative(source.toleranceSeconds, 0);
  const fps = sanitizeFps(source.fps);
  const leadInSeconds = finiteNonNegative(source.leadInSeconds, DEFAULT_LEAD_IN_SECONDS);
  const scenePaddingSeconds = finiteNonNegative(
    source.scenePaddingSeconds,
    DEFAULT_SCENE_PADDING_SECONDS,
  );
  const minSceneFramesInput = source.minSceneFrames;
  const minSceneFrames = isFiniteNumber(minSceneFramesInput)
    ? Math.max(1, Math.round(minSceneFramesInput))
    : minSceneFramesFor(DEFAULT_MIN_SCENE_SECONDS, fps);

  const inputFrames = (Array.isArray(source.sceneDurationsFrames) ? source.sceneDurationsFrames : []).map(
    (value) => Math.max(0, Math.round(finiteNonNegative(value, 0))),
  );
  const sceneCount = inputFrames.length;
  const actualNarration = (Array.isArray(source.actualNarrationSecondsByScene)
    ? source.actualNarrationSecondsByScene
    : []
  ).slice(0, sceneCount);
  const overlaps = resolveSceneOverlaps(source.transitionOverlapFrames, sceneCount);
  const totalOverlapFrames = sumNumbers(overlaps);

  const minimumFrames = inputFrames.map((_, index) => {
    const narrationSeconds = finiteNonNegative(actualNarration[index], 0);
    const requiredSeconds = leadInSeconds + scenePaddingSeconds + narrationSeconds;
    return Math.max(minSceneFrames, Math.ceil(requiredSeconds * fps - EPSILON));
  });
  const minimumTotalFrames = sumNumbers(minimumFrames);
  const minFeasibleFrames = Math.max(0, minimumTotalFrames - totalOverlapFrames);
  const minFeasibleSeconds = minFeasibleFrames / fps;

  const toleranceLimitSeconds = targetSeconds + toleranceSeconds;
  const feasible = minFeasibleSeconds <= toleranceLimitSeconds + EPSILON;
  const targetFrames = Math.max(0, Math.round(targetSeconds * fps));

  let sceneDurationsFrames: number[];
  let compositionFrames: number;
  let reason: string;
  let overrunSeconds: number;

  if (sceneCount === 0) {
    sceneDurationsFrames = [];
    compositionFrames = 0;
    overrunSeconds = 0;
    reason = "No scenes to reconcile; no timing changes were made.";
  } else if (!feasible) {
    // Overrun: keep the narration intact and return the minimum feasible scenes.
    sceneDurationsFrames = minimumFrames.slice();
    compositionFrames = minFeasibleFrames;
    overrunSeconds = Math.max(0, minFeasibleSeconds - toleranceLimitSeconds);
    reason =
      `Timeline needs at least ${minFeasibleSeconds.toFixed(2)}s (narration + lead-in/padding and minimum scene ` +
      `lengths), over the ${targetSeconds.toFixed(2)}s target ±${toleranceSeconds.toFixed(2)}s by ` +
      `${overrunSeconds.toFixed(2)}s. Keeping minimum feasible scene lengths; narration was not clipped or compressed.`;
  } else if (minFeasibleSeconds <= targetSeconds + EPSILON) {
    // Fits at or under target: fit to target with extra frames distributed by minimum frames.
    const desiredTotalFrames = targetFrames + totalOverlapFrames;
    const totalSceneFrames = Math.max(desiredTotalFrames, minimumTotalFrames);
    sceneDurationsFrames = distributeIntegerTotal(totalSceneFrames, minimumFrames);
    compositionFrames = Math.max(0, totalSceneFrames - totalOverlapFrames);
    overrunSeconds = 0;
    const extraFrames = Math.max(0, totalSceneFrames - minimumTotalFrames);
    reason =
      `Fitted to target ${targetSeconds.toFixed(2)}s: minimum feasible ${minFeasibleSeconds.toFixed(2)}s, ` +
      `${extraFrames} extra frame(s) distributed across ${sceneCount} scene(s).`;
  } else {
    // Minimum feasible is above target but inside tolerance: accept the minimum, add nothing.
    sceneDurationsFrames = minimumFrames.slice();
    compositionFrames = minFeasibleFrames;
    overrunSeconds = 0;
    reason =
      `Minimum feasible ${minFeasibleSeconds.toFixed(2)}s is above target ${targetSeconds.toFixed(2)}s but within ` +
      `tolerance ±${toleranceSeconds.toFixed(2)}s; accepted minimum scene lengths with no extra frames.`;
  }

  const compositionSeconds = compositionFrames / fps;
  const deviationSeconds = compositionSeconds - targetSeconds;
  const withinTolerance = Math.abs(deviationSeconds) <= toleranceSeconds + EPSILON;
  const adjustedFrames = sceneDurationsFrames.map(
    (frames, index) => frames - (inputFrames[index] ?? 0),
  );

  return {
    sceneDurationsFrames,
    compositionSeconds,
    minFeasibleSeconds,
    targetSeconds,
    toleranceSeconds,
    deviationSeconds,
    withinTolerance,
    feasible,
    overrunSeconds,
    adjustedFrames,
    reason,
  };
}

// ─── Reporting ──────────────────────────────────────────────────────────────

function formatSecondsSummary(value: number): string {
  return `${value.toFixed(2)}s`;
}

function formatDeltaSummary(value: number): string {
  const safe = Math.abs(value) < 0.005 ? 0 : value;
  return `${safe >= 0 ? "+" : ""}${safe.toFixed(2)}s`;
}

/**
 * Builds the unified timing report used by QA and logs.
 *
 * - `plannedDeviationSeconds = plannedCompositionSeconds - targetSeconds`
 * - `actualDeviationSeconds = actualNarrationSeconds - targetSeconds`
 *   (null when actual narration is unknown)
 * - `finalDeviationSeconds = finalSeconds - targetSeconds`, where `finalSeconds`
 *   is `finalVideoSeconds` when measured, otherwise `finalCompositionSeconds`
 *   (null when neither is known)
 * - status: "unknown" when no final duration is known (withinTolerance null);
 *   "within_target" when |final - target| <= 1e-6s; "within_tolerance" when
 *   |final - target| <= tolerance (+1e-6s); "overrun" for any other deviation
 *   (including finals shorter than target - tolerance, since the status enum has
 *   no separate underrun value). `withinTolerance` is null only for "unknown".
 *
 * The summary states the durations in seconds; an unknown report says timing
 * has not been measured and never claims the result is within target. The
 * summary also states the estimate-vs-actual difference (in addition to the
 * actual-vs-target deviation field).
 */
export function timingReport(input: TimingReportInput): TimingReportResult {
  const source = (input && typeof input === "object" ? input : {}) as Partial<TimingReportInput>;
  const targetSeconds = finiteNonNegative(source.targetSeconds, 0);
  const toleranceSeconds = finiteNonNegative(source.toleranceSeconds, 0);
  const estimatedNarrationSeconds = finiteNonNegative(source.estimatedNarrationSeconds, 0);
  const actualNarrationSeconds = isFiniteNumber(source.actualNarrationSeconds)
    ? Math.max(0, source.actualNarrationSeconds)
    : null;
  const plannedCompositionSeconds = finiteNonNegative(source.plannedCompositionSeconds, 0);
  const finalCompositionSeconds = isFiniteNumber(source.finalCompositionSeconds)
    ? Math.max(0, source.finalCompositionSeconds)
    : null;
  const finalVideoSeconds = isFiniteNumber(source.finalVideoSeconds)
    ? Math.max(0, source.finalVideoSeconds)
    : null;
  const sceneDurations = Array.isArray(source.sceneDurationsSeconds)
    ? source.sceneDurationsSeconds
    : null;

  const plannedDeviationSeconds = plannedCompositionSeconds - targetSeconds;
  const actualDeviationSeconds =
    actualNarrationSeconds === null ? null : actualNarrationSeconds - targetSeconds;
  const finalSeconds = finalVideoSeconds ?? finalCompositionSeconds;
  const finalDeviationSeconds = finalSeconds === null ? null : finalSeconds - targetSeconds;

  let status: TimingStatus;
  let withinTolerance: boolean | null;
  if (finalSeconds === null || finalDeviationSeconds === null) {
    status = "unknown";
    withinTolerance = null;
  } else if (Math.abs(finalDeviationSeconds) <= TARGET_EPSILON_SECONDS) {
    status = "within_target";
    withinTolerance = true;
  } else if (Math.abs(finalDeviationSeconds) <= toleranceSeconds + EPSILON) {
    status = "within_tolerance";
    withinTolerance = true;
  } else {
    status = "overrun";
    withinTolerance = false;
  }

  const sceneCount = sceneDurations && sceneDurations.length > 0 ? sceneDurations.length : null;
  const scenePhrase =
    sceneCount === null ? "" : ` across ${sceneCount} scene${sceneCount === 1 ? "" : "s"}`;
  let narrationPhrase =
    `Narration estimated ${formatSecondsSummary(estimatedNarrationSeconds)}${scenePhrase}`;
  if (actualNarrationSeconds !== null) {
    narrationPhrase +=
      `, actual ${formatSecondsSummary(actualNarrationSeconds)} ` +
      `(${formatDeltaSummary(actualNarrationSeconds - estimatedNarrationSeconds)} vs estimate; ` +
      `${formatDeltaSummary(actualNarrationSeconds - targetSeconds)} vs target)`;
  }
  const plannedPhrase =
    `planned composition ${formatSecondsSummary(plannedCompositionSeconds)} ` +
    `(${formatDeltaSummary(plannedDeviationSeconds)} vs target)`;

  let summary: string;
  if (status === "unknown" || finalSeconds === null || finalDeviationSeconds === null) {
    summary =
      `Timing unknown: final duration has not been measured yet ` +
      `(target ${formatSecondsSummary(targetSeconds)}, tolerance ±${formatSecondsSummary(toleranceSeconds)}). ` +
      `${narrationPhrase}. Planned composition ${formatSecondsSummary(plannedCompositionSeconds)} ` +
      `(${formatDeltaSummary(plannedDeviationSeconds)} vs target).`;
  } else {
    const finalLabel = finalVideoSeconds !== null ? "final video" : "final composition";
    let finalValue = `${finalLabel} ${formatSecondsSummary(finalSeconds)}`;
    if (
      finalVideoSeconds !== null &&
      finalCompositionSeconds !== null &&
      Math.abs(finalVideoSeconds - finalCompositionSeconds) > 0.0005
    ) {
      finalValue += ` (final composition ${formatSecondsSummary(finalCompositionSeconds)})`;
    }
    const comparison =
      `${finalValue} vs target ${formatSecondsSummary(targetSeconds)} ` +
      `(${formatDeltaSummary(finalDeviationSeconds)}; tolerance ±${formatSecondsSummary(toleranceSeconds)})`;
    let lead: string;
    if (status === "within_target") lead = `On target: ${comparison}.`;
    else if (status === "within_tolerance") lead = `Within tolerance: ${comparison}.`;
    else if (finalDeviationSeconds > 0) lead = `Overrun: ${comparison}.`;
    else lead = `Under target (out of tolerance): ${comparison}.`;
    summary = `${lead} ${narrationPhrase}. ${plannedPhrase[0]?.toUpperCase() ?? ""}${plannedPhrase.slice(1)}.`;
  }

  return {
    targetSeconds,
    toleranceSeconds,
    estimatedNarrationSeconds,
    actualNarrationSeconds,
    plannedCompositionSeconds,
    finalCompositionSeconds,
    finalVideoSeconds,
    plannedDeviationSeconds,
    actualDeviationSeconds,
    finalDeviationSeconds,
    withinTolerance,
    status,
    summary,
  };
}
