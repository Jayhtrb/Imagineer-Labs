import { describe, expect, it } from "vitest";
import {
  TIMING_DEFAULTS,
  allocateSceneDurations,
  countSpokenWords,
  estimateNarrationSeconds,
  reconcileCompositionTiming,
  sceneSpeechCapacitySeconds,
  timingReport,
  transitionOverlapFrames,
  transitionOverlapsSeconds,
  wordBudgets,
  type ReconcileCompositionTimingInput,
  type TimingOptions,
  type TimingSceneInput,
} from "./timing";

function options(overrides: Partial<TimingOptions> = {}): TimingOptions {
  return { targetSeconds: 10, toleranceSeconds: 0.5, fps: 30, ...overrides };
}

function scenes(narrations: string[], transitionIn: string = "fade"): TimingSceneInput[] {
  return narrations.map((narration) => ({ narration, transitionIn }));
}

const SHORT_NARRATIONS = ["Start here.", "Then we build.", "Finally, we share it."];
const SHORT_ESTIMATES = [1.05, 1.45, 1.93];
/** 10 spoken words, one sentence => 4.0s + 0.25s = 4.25s at 2.5 wps. */
const LONG_LINE = "This is a longer narration line for testing the budget.";

function reconcileInput(
  overrides: Partial<ReconcileCompositionTimingInput> = {},
): ReconcileCompositionTimingInput {
  return {
    sceneDurationsFrames: [150, 150],
    actualNarrationSecondsByScene: [4.6, 4.6],
    transitionOverlapFrames: [0, 15],
    targetSeconds: 10,
    toleranceSeconds: 0.5,
    fps: 30,
    ...overrides,
  };
}

describe("countSpokenWords", () => {
  it("returns 0 for empty, whitespace and punctuation-only text", () => {
    expect(countSpokenWords("")).toBe(0);
    expect(countSpokenWords("   \n\t ")).toBe(0);
    expect(countSpokenWords("...")).toBe(0);
    expect(countSpokenWords("— ?!")).toBe(0);
    expect(countSpokenWords("🎉 🎬")).toBe(0);
  });

  it("counts words, contractions, hyphenated compounds and numbers", () => {
    expect(countSpokenWords("Hello")).toBe(1);
    expect(countSpokenWords("Hello, world!")).toBe(2);
    expect(countSpokenWords("  one   two\tthree\nfour ")).toBe(4);
    expect(countSpokenWords("don't stop")).toBe(2);
    expect(countSpokenWords("state-of-the-art")).toBe(1);
    expect(countSpokenWords("R2-D2")).toBe(1);
    // Numeric separators keep a number as one word.
    expect(countSpokenWords("3.2 million")).toBe(2);
    expect(countSpokenWords("1,200 people")).toBe(2);
    expect(countSpokenWords("Version 3.2.1 ships")).toBe(3);
    // Missing space after a comma still yields two words.
    expect(countSpokenWords("hello,world")).toBe(2);
    expect(countSpokenWords("café naïve")).toBe(2);
  });

  it("counts CJK characters as words (they are not space-separated)", () => {
    expect(countSpokenWords("你好世界")).toBe(4);
    expect(countSpokenWords("你好 world 2026")).toBe(4);
    expect(countSpokenWords("第2章")).toBe(3);
  });
});

describe("estimateNarrationSeconds", () => {
  it("returns 0 for empty text and at least 0.5s for any non-empty text", () => {
    expect(estimateNarrationSeconds("")).toBe(0);
    expect(estimateNarrationSeconds("   \n\n ")).toBe(0);
    expect(estimateNarrationSeconds("Hi")).toBe(0.5);
    expect(estimateNarrationSeconds("Hi.")).toBe(0.65);
    expect(estimateNarrationSeconds("🎉")).toBe(0.5);
    expect(estimateNarrationSeconds("...")).toBe(0.5);
  });

  it("adds sentence pauses, counting punctuation runs once", () => {
    // 2 / 2.5 = 0.8 + 0.25 (one sentence end).
    expect(estimateNarrationSeconds("Hello world.")).toBe(1.05);
    // 3 / 2.5 = 1.2 + 3 * 0.25.
    expect(estimateNarrationSeconds("One. Two. Three.")).toBe(1.95);
    // 2 / 2.5 = 0.8 + 2 * 0.25 ("..." and "?!" each count once).
    expect(estimateNarrationSeconds("Wait... what?!")).toBe(1.3);
  });

  it("adds clause pauses for commas, semicolons and colons", () => {
    // 2 / 2.5 = 0.8 + 0.25 + 0.08.
    expect(estimateNarrationSeconds("Hello, world!")).toBe(1.13);
    // 4 / 2.5 = 1.6 + 3 * 0.08.
    expect(estimateNarrationSeconds("A, B; C: D")).toBe(1.84);
  });

  it("ignores decimal points, thousands separators and clock colons", () => {
    // 4 words (Version, 3.2, ships, today) => 1.6 + 0.25.
    expect(estimateNarrationSeconds("Version 3.2 ships today.")).toBe(1.85);
    // 4 words (About, 1,200, people, came) => 1.6 + 0.25.
    expect(estimateNarrationSeconds("About 1,200 people came.")).toBe(1.85);
    // 5 words (At, 10, 30, we, start) => 2.0 + 0.25; ":" is not a pause.
    expect(estimateNarrationSeconds("At 10:30 we start.")).toBe(2.25);
  });

  it("counts line breaks as sentence ends unless the line already ends a sentence", () => {
    // 4 words => 1.6 + one newline pause (0.25).
    expect(estimateNarrationSeconds("First line\nSecond line")).toBe(1.85);
    // Two sentence ends (".", "."), no extra newline pause.
    expect(estimateNarrationSeconds("First line.\nSecond line.")).toBe(2.1);
    // Only "First." ends a sentence; the final unpunctuated line adds nothing.
    expect(estimateNarrationSeconds("First.\n\nSecond")).toBe(1.05);
    // Trailing newline does not add a spurious pause: 2 words, no terminator => 0.8s.
    expect(estimateNarrationSeconds("One two\n")).toBe(0.8);
  });

  it("parses full-width CJK punctuation and characters", () => {
    // 4 CJK chars => 1.6 + 0.25 ("！") + 0.08 ("，").
    expect(estimateNarrationSeconds("你好，世界！")).toBe(1.93);
    // 6 CJK chars => 2.4 + 2 * 0.25 + 0.08.
    expect(estimateNarrationSeconds("你好，世界！再见。")).toBe(2.98);
  });

  it("varies with voice rate", () => {
    expect(estimateNarrationSeconds("Hello world.", { wordsPerSecond: 2 })).toBe(1.25);
    expect(estimateNarrationSeconds("Hello world.", { wordsPerSecond: 2.5 })).toBe(1.05);
    expect(estimateNarrationSeconds("Hello world.", { wordsPerSecond: 3 })).toBe(0.92);
    expect(estimateNarrationSeconds("Hello world.", { wordsPerSecond: 5 })).toBe(0.65);
    expect(estimateNarrationSeconds("Hello world.", { wordsPerSecond: 1.25 })).toBe(1.85);
  });

  it("honors custom pause durations", () => {
    // 3 words at 2.5 wps => 1.2; 2 sentences * 0.4 + 1 clause * 0.1.
    expect(
      estimateNarrationSeconds("Hello, world. Bye!", {
        sentencePauseSeconds: 0.4,
        clausePauseSeconds: 0.1,
      }),
    ).toBe(2.1);
    // 3 words at 3 wps => 1.0; same pauses.
    expect(
      estimateNarrationSeconds("Hello, world. Bye!", {
        wordsPerSecond: 3,
        sentencePauseSeconds: 0.4,
        clausePauseSeconds: 0.1,
      }),
    ).toBe(1.9);
  });
});

describe("transition overlaps", () => {
  it("uses 0 for cut/none/empty and min(24, round(fps * 0.5)) otherwise", () => {
    expect(transitionOverlapFrames("fade", 30)).toBe(15);
    expect(transitionOverlapFrames("slide", 30)).toBe(15);
    expect(transitionOverlapFrames("wipe", 30)).toBe(15);
    expect(transitionOverlapFrames("zoom", 30)).toBe(15);
    expect(transitionOverlapFrames("dissolve", 30)).toBe(15);
    expect(transitionOverlapFrames(" FADE ", 30)).toBe(15);
    expect(transitionOverlapFrames("cut", 30)).toBe(0);
    expect(transitionOverlapFrames("CUT", 30)).toBe(0);
    expect(transitionOverlapFrames("none", 30)).toBe(0);
    expect(transitionOverlapFrames("", 30)).toBe(0);
    expect(transitionOverlapFrames("hard-cut", 30)).toBe(0);
    expect(transitionOverlapFrames(null, 30)).toBe(0);
    expect(transitionOverlapFrames(undefined, 30)).toBe(0);
  });

  it("scales with fps and caps at 24 frames", () => {
    expect(transitionOverlapFrames("fade", 24)).toBe(12);
    expect(transitionOverlapFrames("fade", 25)).toBe(13); // round(12.5)
    expect(transitionOverlapFrames("fade", 12)).toBe(6);
    expect(transitionOverlapFrames("fade", 10)).toBe(5);
    expect(transitionOverlapFrames("fade", 1)).toBe(1);
    expect(transitionOverlapFrames("fade", 50)).toBe(24); // capped
    expect(transitionOverlapFrames("fade", 60)).toBe(24);
    expect(transitionOverlapFrames("fade", 29.97)).toBe(15);
    // Invalid fps falls back to 30.
    expect(transitionOverlapFrames("fade", 0)).toBe(15);
    expect(transitionOverlapFrames("fade", -5)).toBe(15);
    expect(transitionOverlapFrames("fade", Number.NaN)).toBe(15);
    // Default fps is 30.
    expect(transitionOverlapFrames("fade")).toBe(15);
  });

  it("sums overlaps after the first scene only", () => {
    expect(transitionOverlapsSeconds([], 30)).toBe(0);
    expect(transitionOverlapsSeconds(scenes(["a"]), 30)).toBe(0);
    // First scene's transitionIn is ignored: the second is a cut.
    expect(
      transitionOverlapsSeconds(
        scenes(["a", "b"], "fade").map((s, i) => ({
          ...s,
          transitionIn: i === 0 ? "fade" : "cut",
        })),
      ),
    ).toBe(0);
    // 5 scenes, fade on scenes 2..5 => 4 * 15 / 30.
    expect(transitionOverlapsSeconds(scenes(["a", "b", "c", "d", "e"]), 30)).toBe(2);
    // Mixed: cut, fade, cut, fade => 2 * 15 / 30.
    expect(
      transitionOverlapsSeconds([
        { narration: "a", transitionIn: "fade" },
        { narration: "b", transitionIn: "cut" },
        { narration: "c", transitionIn: "fade" },
        { narration: "d", transitionIn: "cut" },
        { narration: "e", transitionIn: "fade" },
      ]),
    ).toBe(1);
    expect(transitionOverlapsSeconds(scenes(["a", "b", "c", "d"]), 24)).toBe(1.5);
    expect(transitionOverlapsSeconds(scenes(["a", "b", "c"]), 60)).toBe(0.8);
  });
});

describe("sceneSpeechCapacitySeconds", () => {
  it("is target + overlaps - (leadIn + padding) * sceneCount", () => {
    // 10 + 4 * 0.5 - 5 * 0.75 = 8.25
    expect(sceneSpeechCapacitySeconds(5, options())).toBe(8.25);
    // 12 + 2 * 0.5 - 3 * 0.75 = 10.75
    expect(sceneSpeechCapacitySeconds(3, options({ targetSeconds: 12 }))).toBeCloseTo(10.75, 10);
    // Single scene has no transition overlap: 10 - 0.75 = 9.25
    expect(sceneSpeechCapacitySeconds(1, options())).toBe(9.25);
    // 10 + 4 * 0.4 - 5 * 0.75 = 7.85 at 60fps.
    expect(sceneSpeechCapacitySeconds(5, options({ fps: 60 }))).toBeCloseTo(7.85, 10);
    // 24fps: 10 + 4 * 0.5 - 3.75 = 8.25.
    expect(sceneSpeechCapacitySeconds(5, options({ fps: 24 }))).toBeCloseTo(8.25, 10);
  });

  it("honors transition, lead-in and padding overrides", () => {
    // No transition overlaps: 10 - 3.75 = 6.25.
    expect(sceneSpeechCapacitySeconds(5, options({ transitionOverlapFrames: 0 }))).toBe(6.25);
    // 4 * 10/30 overlap: 10 + 1.333... - 3.75.
    expect(sceneSpeechCapacitySeconds(5, options({ transitionOverlapFrames: 10 }))).toBeCloseTo(
      10 + 4 * (10 / 30) - 3.75,
      10,
    );
    // leadIn 0.1 + padding 0.25 => 0.35 per scene: 10 + 2 - 1.75 = 10.25.
    expect(
      sceneSpeechCapacitySeconds(5, options({ leadInSeconds: 0.1, scenePaddingSeconds: 0.25 })),
    ).toBeCloseTo(10.25, 10);
  });

  it("never goes below 0 and handles empty/negative counts", () => {
    // 1 + 2 - 3.75 => clamped to 0.
    expect(sceneSpeechCapacitySeconds(5, options({ targetSeconds: 1 }))).toBe(0);
    expect(sceneSpeechCapacitySeconds(0, options())).toBe(0);
    expect(sceneSpeechCapacitySeconds(-3, options())).toBe(0);
  });
});

describe("wordBudgets", () => {
  it("shows an insufficient budget for long narration in a 10s / 5-scene plan", () => {
    const longScenes = scenes([LONG_LINE, LONG_LINE, LONG_LINE, LONG_LINE, LONG_LINE]);
    const budgets = wordBudgets(longScenes, options());
    // Each line: 10 words => 4.0s + 0.25s = 4.25s; 5 * 4.25 = 21.25s.
    expect(budgets.estimatedNarrationSeconds).toBe(21.25);
    expect(budgets.speechBudgetSeconds).toBe(8.25);
    expect(budgets.fitsBudget).toBe(false);
    // floor(8.25 * 2.5) = floor(20.625) = 20 words.
    expect(budgets.totalWords).toBe(20);
    // Every scene needs the same minimum (0.25 + 4.25 + 0.5 = 5s) => even split.
    expect(budgets.perSceneWords).toEqual([4, 4, 4, 4, 4]);
    expect(budgets.perSceneWords.reduce((a, b) => a + b, 0)).toBe(budgets.totalWords);
  });

  it("fits short lines in a 12s / 3-scene plan", () => {
    const budgets = wordBudgets(scenes(SHORT_NARRATIONS), options({ targetSeconds: 12 }));
    expect(budgets.estimatedNarrationSeconds).toBe(4.43);
    expect(budgets.speechBudgetSeconds).toBeCloseTo(10.75, 10);
    expect(budgets.fitsBudget).toBe(true);
    // floor(10.75 * 2.5) = 26 words.
    expect(budgets.totalWords).toBe(26);
    // Minimum durations: max(2, 1.8)=2, max(2, 2.2)=2.2, max(2, 2.68)=2.68.
    // 26 * [2, 2.2, 2.68] / 6.88 = [7.558, 8.314, 10.128] => floors [7,8,10] + 1 remainder
    // to the largest fraction (scene 1) => [8, 8, 10].
    expect(budgets.perSceneWords).toEqual([8, 8, 10]);
  });

  it("uses each scene's actual transition (cuts free more speech budget)", () => {
    const lines = ["Hello world.", "Hello world."];
    const cuts = wordBudgets(scenes(lines, "cut"), options());
    // 10 + 0 - 2 * 0.75 = 8.5s => floor(21.25) = 21 words.
    expect(cuts.speechBudgetSeconds).toBe(8.5);
    expect(cuts.totalWords).toBe(21);
    expect(cuts.perSceneWords).toEqual([11, 10]);
    expect(cuts.fitsBudget).toBe(true);

    const fades = wordBudgets(scenes(lines, "fade"), options());
    // 10 + 0.5 - 1.5 = 9s => floor(22.5) = 22 words.
    expect(fades.speechBudgetSeconds).toBe(9);
    expect(fades.totalWords).toBe(22);
    expect(fades.perSceneWords).toEqual([11, 11]);

    // The first scene's transitionIn is ignored: fade then cut behaves like cuts.
    const fadeThenCut = wordBudgets(
      [
        { narration: "Hello world.", transitionIn: "fade" },
        { narration: "Hello world.", transitionIn: "cut" },
      ],
      options(),
    );
    expect(fadeThenCut.speechBudgetSeconds).toBe(8.5);
    expect(fadeThenCut.totalWords).toBe(21);
  });

  it("respects the configured wordsPerSecond", () => {
    const empty = scenes(["", "", "", "", ""]);
    const budgets = wordBudgets(empty, options({ wordsPerSecond: 3 }));
    expect(budgets.fitsBudget).toBe(true);
    expect(budgets.totalWords).toBe(24); // floor(8.25 * 3)
    expect(budgets.perSceneWords).toEqual([5, 5, 5, 5, 4]);
  });

  it("is exact at the budget boundary and returns empty budgets for no scenes", () => {
    const boundary = options({
      leadInSeconds: 0,
      scenePaddingSeconds: 0,
      sentencePauseSeconds: 0,
      clausePauseSeconds: 0,
    });
    const words = (count: number) => Array.from({ length: count }, () => "word").join(" ") + ".";
    // 25 words at 2.5 wps = 10.0s == capacity (10s, one scene).
    const exact = wordBudgets(scenes([words(25)]), boundary);
    expect(exact.estimatedNarrationSeconds).toBe(10);
    expect(exact.speechBudgetSeconds).toBe(10);
    expect(exact.fitsBudget).toBe(true);
    expect(exact.totalWords).toBe(25);
    expect(exact.perSceneWords).toEqual([25]);

    const over = wordBudgets(scenes([words(26)]), boundary);
    expect(over.estimatedNarrationSeconds).toBe(10.4);
    expect(over.fitsBudget).toBe(false);
    expect(over.totalWords).toBe(25);
    expect(over.perSceneWords).toEqual([25]);

    expect(wordBudgets([], options())).toEqual({
      totalWords: 0,
      perSceneWords: [],
      speechBudgetSeconds: 0,
      estimatedNarrationSeconds: 0,
      fitsBudget: true,
    });
  });
});

describe("allocateSceneDurations", () => {
  it("allocates the target across scenes, conserves frames, and honors minimums", () => {
    const allocation = allocateSceneDurations(
      scenes(SHORT_NARRATIONS),
      options({ targetSeconds: 12 }),
    );
    expect(allocation.estimatedNarrationSecondsByScene).toEqual(SHORT_ESTIMATES);
    expect(allocation.estimatedNarrationSeconds).toBe(4.43);
    expect(allocation.speechBudgetSeconds).toBeCloseTo(10.75, 10);
    // Minimum frames: max(60, 54)=60, max(60, 66)=66, max(60, 81)=81 (sum 207).
    // Target total: 360 + 2 * 15 overlaps = 390. Extra 183 frames distributed by
    // minimums: [113.04, 124.35, 152.61] => [113, 124, 153].
    expect(allocation.sceneDurationsFrames).toEqual([113, 124, 153]);
    expect(allocation.sceneDurationsFrames.reduce((a, b) => a + b, 0)).toBe(390);
    expect(
      allocation.sceneDurationsFrames.every((frames) => Number.isInteger(frames) && frames >= 60),
    ).toBe(true);
    expect(allocation.sceneDurationsFrames.map((frames) => frames / 30)).toEqual(
      allocation.sceneDurationsSeconds,
    );
    expect(allocation.sceneDurationsSeconds).toEqual([113 / 30, 124 / 30, 153 / 30]);
    expect(allocation.totalSceneFrames).toBe(390);
    // (390 - 30 overlaps) / 30 = 12.
    expect(allocation.plannedCompositionSeconds).toBe(12);
    expect(allocation.fitsBudget).toBe(true);
    expect(allocation.overrunSeconds).toBe(0);
    // Every scene is long enough for leadIn + estimate + padding.
    allocation.sceneDurationsSeconds.forEach((seconds, index) => {
      expect(seconds).toBeGreaterThanOrEqual(0.25 + SHORT_ESTIMATES[index]! + 0.5 - 1e-9);
    });
  });

  it("reports an overrun for overlong narration and never clips it", () => {
    const longScenes = scenes([LONG_LINE, LONG_LINE, LONG_LINE, LONG_LINE, LONG_LINE]);
    const allocation = allocateSceneDurations(longScenes, options());
    // 10s target + 4 * 15-frame overlaps = 360 frames available;
    // each scene needs 5.0s * 30 = 150 frames => 750 frames minimum.
    expect(allocation.sceneDurationsFrames).toEqual([150, 150, 150, 150, 150]);
    expect(allocation.estimatedNarrationSecondsByScene).toEqual([4.25, 4.25, 4.25, 4.25, 4.25]);
    expect(allocation.estimatedNarrationSeconds).toBe(21.25);
    expect(allocation.speechBudgetSeconds).toBe(8.25);
    expect(allocation.totalSceneFrames).toBe(750);
    // (750 - 60 overlaps) / 30 = 23s planned composition.
    expect(allocation.plannedCompositionSeconds).toBe(23);
    expect(allocation.fitsBudget).toBe(false);
    expect(allocation.overrunSeconds).toBe(13);
    // No clipping: each scene is at least leadIn + estimate + padding (5.0s).
    allocation.sceneDurationsSeconds.forEach((seconds) =>
      expect(seconds).toBeGreaterThanOrEqual(5),
    );
    expect(allocation.estimatedNarrationSeconds).toBeLessThan(allocation.plannedCompositionSeconds);
  });

  it("judges the planning budget against the target, not the tolerance", () => {
    // Two 11-word lines: 11/2.5 = 4.4 + 0.25 = 4.65s each => minimum scene 5.4s = 162 frames.
    const narration = "one two three four five six seven eight nine ten eleven.";
    const allocation = allocateSceneDurations(scenes([narration, narration]), options());
    // Speech budget: 10 + 0.5 - 1.5 = 9s; estimated narration 9.3s => does not fit.
    expect(allocation.estimatedNarrationSeconds).toBe(9.3);
    expect(allocation.speechBudgetSeconds).toBe(9);
    expect(allocation.fitsBudget).toBe(false);
    // Min feasible composition: 2 * 162 - 15 = 309 frames = 10.3s (within 0.5s tolerance).
    expect(allocation.sceneDurationsFrames).toEqual([162, 162]);
    expect(allocation.plannedCompositionSeconds).toBeCloseTo(10.3, 10);
    expect(allocation.overrunSeconds).toBeCloseTo(0.3, 10);
    // The word budget check agrees.
    expect(wordBudgets(scenes([narration, narration]), options()).fitsBudget).toBe(false);
  });

  it("distributes extra time proportionally to scene minimums", () => {
    // 1 wps, no lead-in/padding, 1s min scene, no transition overlaps.
    const proportional = options({
      targetSeconds: 10,
      wordsPerSecond: 1,
      minSceneSeconds: 1,
      leadInSeconds: 0,
      scenePaddingSeconds: 0,
    });
    const allocation = allocateSceneDurations(
      [
        { narration: "One.", transitionIn: "cut" },
        { narration: "One two.", transitionIn: "cut" },
        { narration: "One two three.", transitionIn: "cut" },
      ],
      proportional,
    );
    // Estimates: 1.25s, 2.25s, 3.25s => minimum frames 38, 68, 98 (sum 204).
    // 300 target frames * [38, 68, 98] / 204 = [55.88, 100, 144.12] => [56, 100, 144].
    expect(allocation.estimatedNarrationSecondsByScene).toEqual([1.25, 2.25, 3.25]);
    expect(allocation.sceneDurationsFrames).toEqual([56, 100, 144]);
    expect(allocation.sceneDurationsFrames.reduce((a, b) => a + b, 0)).toBe(300);
    expect(allocation.plannedCompositionSeconds).toBe(10);
    expect(allocation.fitsBudget).toBe(true);
    expect(allocation.overrunSeconds).toBe(0);
  });

  it("keeps every scene at the minimum when narration is short or empty", () => {
    const allocation = allocateSceneDurations(scenes(["", "", "", "", ""]), options());
    // All minimums are 60 frames (2s); 360 total frames (300 + 60 overlaps) => 72 each.
    expect(allocation.sceneDurationsFrames).toEqual([72, 72, 72, 72, 72]);
    expect(allocation.sceneDurationsSeconds).toEqual([2.4, 2.4, 2.4, 2.4, 2.4]);
    expect(allocation.totalSceneFrames).toBe(360);
    expect(allocation.plannedCompositionSeconds).toBe(10);
    expect(allocation.estimatedNarrationSeconds).toBe(0);
    expect(allocation.fitsBudget).toBe(true);
    expect(allocation.overrunSeconds).toBe(0);
  });

  it("honors a custom minSceneSeconds", () => {
    const allocation = allocateSceneDurations(
      scenes(["", ""]),
      options({ targetSeconds: 9, minSceneSeconds: 4 }),
    );
    // Min frames 4 * 30 = 120 each; target total 270 + 15 overlaps = 285.
    // 285 split over equal minimums => [143, 142] (tie goes to the earlier scene).
    expect(allocation.sceneDurationsFrames).toEqual([143, 142]);
    expect(allocation.totalSceneFrames).toBe(285);
    expect(allocation.plannedCompositionSeconds).toBe(9);
    expect(allocation.fitsBudget).toBe(true);
  });

  it("handles mixed transitions, transition overrides and 24/60 fps", () => {
    // 24fps: 10s, narrations "One." / "Two." / "Three." (0.65s each), cut/fade/wipe.
    // Overlaps: 0 + 12 + 12 = 24 frames; target total 240 + 24 = 264.
    const at24 = allocateSceneDurations(
      [
        { narration: "One.", transitionIn: "cut" },
        { narration: "Two.", transitionIn: "fade" },
        { narration: "Three.", transitionIn: "wipe" },
      ],
      options({ targetSeconds: 10, fps: 24 }),
    );
    expect(at24.estimatedNarrationSecondsByScene).toEqual([0.65, 0.65, 0.65]);
    expect(at24.estimatedNarrationSeconds).toBe(1.95);
    expect(at24.speechBudgetSeconds).toBeCloseTo(8.75, 10); // 10 + 1 - 2.25
    expect(at24.sceneDurationsFrames).toEqual([88, 88, 88]);
    expect(at24.plannedCompositionSeconds).toBe(10);
    expect(at24.fitsBudget).toBe(true);

    // 24fps, empty narrations: 240 + 24 = 264 => 88 each, all >= 48-frame minimum.
    const empty24 = allocateSceneDurations(
      scenes(["", "", ""]),
      options({ targetSeconds: 10, fps: 24 }),
    );
    expect(empty24.sceneDurationsFrames).toEqual([88, 88, 88]);
    expect(empty24.plannedCompositionSeconds).toBe(10);

    // 60fps, 12s, 3 empty scenes: target 720 + 2 * 24 overlaps = 768 => 256 each.
    const empty60 = allocateSceneDurations(
      scenes(["", "", ""]),
      options({ targetSeconds: 12, fps: 60 }),
    );
    expect(empty60.sceneDurationsFrames).toEqual([256, 256, 256]);
    expect(empty60.totalSceneFrames).toBe(768);
    expect(empty60.plannedCompositionSeconds).toBe(12);

    // Explicit transition overlap override: 4 empty fade scenes at 30fps, 10-frame overlaps
    // => target total 300 + 30 = 330 => [83, 83, 82, 82] (ties go to earlier scenes).
    const overridden = allocateSceneDurations(
      scenes(["", "", "", ""]),
      options({ transitionOverlapFrames: 10 }),
    );
    expect(overridden.sceneDurationsFrames).toEqual([83, 83, 82, 82]);
    expect(overridden.totalSceneFrames).toBe(330);
    expect(overridden.plannedCompositionSeconds).toBe(10);
    expect(overridden.fitsBudget).toBe(true);
  });

  it("rounds the target to whole frames", () => {
    const a = allocateSceneDurations(scenes(["Hello world."]), options({ targetSeconds: 10.01 }));
    // round(10.01 * 30) = round(300.3) = 300 frames.
    expect(a.sceneDurationsFrames).toEqual([300]);
    expect(a.plannedCompositionSeconds).toBe(10);
    expect(a.fitsBudget).toBe(true);
    expect(a.overrunSeconds).toBe(0);

    const b = allocateSceneDurations(scenes(["Hello world."]), options({ targetSeconds: 10.02 }));
    // round(10.02 * 30) = round(300.6) = 301 frames => 10.0333s.
    expect(b.sceneDurationsFrames).toEqual([301]);
    expect(b.plannedCompositionSeconds).toBeCloseTo(301 / 30, 10);
    expect(b.fitsBudget).toBe(true);
    expect(b.overrunSeconds).toBe(0);
  });

  it("does not treat a one-frame frame-rounding excess as an overrun when the seconds budget fits", () => {
    // Two 10-word lines with one sentence each: 10/2.5 + 0.25 = 4.5s each.
    const line = "One two three four five. Six seven eight nine ten.";
    const sceneInputs = scenes([line, line]);
    expect(estimateNarrationSeconds(line)).toBe(4.5);
    const allocation = allocateSceneDurations(sceneInputs, options());
    // Speech budget 10 + 0.5 - 1.5 = 9s, estimates 9.0s => fits the seconds budget.
    // Each scene needs 0.25 + 4.5 + 0.5 = 5.25s => 157.5 frames => 158 frames.
    // Available total is 300 + 15 = 315 frames < 316, so the minimum frames are used.
    expect(allocation.speechBudgetSeconds).toBeCloseTo(9, 10);
    expect(allocation.estimatedNarrationSeconds).toBe(9);
    expect(allocation.fitsBudget).toBe(true);
    expect(allocation.sceneDurationsFrames).toEqual([158, 158]);
    expect(allocation.plannedCompositionSeconds).toBeCloseTo(301 / 30, 10);
    expect(allocation.overrunSeconds).toBe(0);
    // The seconds-level word budget also reports a fit.
    expect(wordBudgets(sceneInputs, options()).fitsBudget).toBe(true);
  });

  it("is deterministic, conserves frame totals, and does not mutate its inputs", () => {
    const input: TimingSceneInput[] = [
      { title: "One", narration: "Start here.", transitionIn: "fade" },
      { title: "Two", narration: "Then we build.", transitionIn: "fade" },
      { title: "Three", narration: "Finally, we share it.", transitionIn: "fade" },
    ];
    const snapshot = JSON.parse(JSON.stringify(input)) as TimingSceneInput[];
    const first = allocateSceneDurations(input, options({ targetSeconds: 12 }));
    const second = allocateSceneDurations(input, options({ targetSeconds: 12 }));
    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
    expect(first.sceneDurationsFrames.reduce((a, b) => a + b, 0)).toBe(first.totalSceneFrames);
    expect(first.estimatedNarrationSecondsByScene.reduce((a, b) => a + b, 0)).toBeCloseTo(
      first.estimatedNarrationSeconds,
      10,
    );
  });
});

describe("reconcileCompositionTiming", () => {
  it("fits the target with extra frames when narration is shorter than planned", () => {
    // Target 10s, two scenes, 15-frame fade overlap, actual narration 0.5s each.
    const result = reconcileCompositionTiming(
      reconcileInput({
        sceneDurationsFrames: [150, 150],
        actualNarrationSecondsByScene: [0.5, 0.5],
        transitionOverlapFrames: [0, 15],
      }),
    );
    // Minimum frames: max(60, ceil((0.25 + 0.5 + 0.5) * 30)) = max(60, 38) = 60 each.
    // Target total: 300 + 15 = 315 => 157.5 each => [158, 157].
    expect(result.sceneDurationsFrames).toEqual([158, 157]);
    expect(result.minFeasibleSeconds).toBe(3.5); // (120 - 15) / 30
    expect(result.compositionSeconds).toBe(10);
    expect(result.deviationSeconds).toBe(0);
    expect(result.withinTolerance).toBe(true);
    expect(result.feasible).toBe(true);
    expect(result.overrunSeconds).toBe(0);
    expect(result.adjustedFrames).toEqual([8, 7]);
    expect(result.targetSeconds).toBe(10);
    expect(result.toleranceSeconds).toBe(0.5);
    expect(result.reason).toMatch(/Fitted to target 10\.00s/);
    // No silent compression: scenes stay at or above their minimums (60 frames).
    result.sceneDurationsFrames.forEach((frames) => expect(frames).toBeGreaterThanOrEqual(60));
  });

  it("expands scenes and reports within tolerance when actual narration is longer but still allowed", () => {
    // Actual narration 4.6s each => minimum scene = 0.25 + 4.6 + 0.5 = 5.35s => 161 frames.
    const result = reconcileCompositionTiming(
      reconcileInput({
        sceneDurationsFrames: [150, 150],
        actualNarrationSecondsByScene: [4.6, 4.6],
      }),
    );
    // Min feasible composition: (161 + 161 - 15) / 30 = 307/30 = 10.2333s.
    // This is above target 10s but within tolerance 10.5s: keep the minimums, add nothing.
    expect(result.sceneDurationsFrames).toEqual([161, 161]);
    expect(result.minFeasibleSeconds).toBeCloseTo(307 / 30, 10);
    expect(result.compositionSeconds).toBeCloseTo(307 / 30, 10);
    expect(result.deviationSeconds).toBeCloseTo(307 / 30 - 10, 10);
    expect(result.withinTolerance).toBe(true);
    expect(result.feasible).toBe(true);
    expect(result.overrunSeconds).toBe(0);
    expect(result.adjustedFrames).toEqual([11, 11]);
    expect(result.reason).toMatch(/within\s+tolerance/);
    // The scenes expanded (relative to input) and each is at least narration + lead-in + padding.
    result.sceneDurationsFrames.forEach((frames, index) => {
      expect(frames).toBeGreaterThan(150);
      expect(frames / 30).toBeGreaterThanOrEqual(0.25 + 4.6 + 0.5 - 1e-9);
      expect(frames).toBe(index === 0 ? 161 : 161);
    });
  });

  it("keeps the target and expands scenes when actual narration is longer than estimated but fits", () => {
    // Planned from allocate() for 12s / 3 scenes: [113, 124, 153].
    // Actual narration [2.0, 3.0, 2.5] is longer than the estimates [1.05, 1.45, 1.93].
    const result = reconcileCompositionTiming({
      sceneDurationsFrames: [113, 124, 153],
      actualNarrationSecondsByScene: [2.0, 3.0, 2.5],
      transitionOverlapFrames: [0, 15, 15],
      targetSeconds: 12,
      toleranceSeconds: 0.5,
      fps: 30,
    });
    // Minimum frames: [83, 113, 98] (sum 294). Min feasible = (294 - 30) / 30 = 8.8s <= 12s.
    // Target total: 360 + 30 = 390 frames; 390 * [83, 113, 98] / 294 = [110.10, 149.90, 130.00]
    // => [110, 150, 130].
    expect(result.minFeasibleSeconds).toBeCloseTo(8.8, 10);
    expect(result.sceneDurationsFrames).toEqual([110, 150, 130]);
    expect(result.compositionSeconds).toBe(12);
    expect(result.deviationSeconds).toBe(0);
    expect(result.withinTolerance).toBe(true);
    expect(result.feasible).toBe(true);
    expect(result.overrunSeconds).toBe(0);
    expect(result.adjustedFrames).toEqual([-3, 26, -23]);
    expect(result.reason).toMatch(/Fitted to target 12\.00s/);
    result.sceneDurationsFrames.forEach((frames, index) => {
      expect(frames).toBeGreaterThanOrEqual([83, 113, 98][index]!);
      expect(frames / 30).toBeGreaterThanOrEqual(0.25 + [2.0, 3.0, 2.5][index]! + 0.5 - 1e-9);
    });
  });

  it("accepts the minimum feasible composition inside tolerance with zero extra frames", () => {
    const actual = [2.5, 3.5, 3.0];
    const result = reconcileCompositionTiming({
      sceneDurationsFrames: [100, 100, 100],
      actualNarrationSecondsByScene: actual,
      transitionOverlapFrames: [0, 15, 15],
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      fps: 30,
    });
    // Min frames: ceil((leadIn + actual + padding) * 30) = [98, 128, 113] (sum 339).
    // Min feasible: (339 - 30) / 30 = 10.3s > target 10s but <= 10.5s.
    expect(result.sceneDurationsFrames).toEqual([98, 128, 113]);
    expect(result.minFeasibleSeconds).toBeCloseTo(10.3, 10);
    expect(result.compositionSeconds).toBeCloseTo(10.3, 10);
    expect(result.deviationSeconds).toBeCloseTo(0.3, 10);
    expect(result.withinTolerance).toBe(true);
    expect(result.feasible).toBe(true);
    expect(result.overrunSeconds).toBe(0);
    expect(result.adjustedFrames).toEqual([-2, 28, 13]);
    expect(result.reason).toMatch(/within\s+tolerance/);
    // No extra frames were added beyond the minimum feasible frames.
    expect(result.sceneDurationsFrames).toEqual([98, 128, 113]);
    result.sceneDurationsFrames.forEach((frames, index) => {
      expect(frames / 30).toBeGreaterThanOrEqual(0.25 + actual[index]! + 0.5 - 1e-9);
    });
  });

  it("rejects an overrun beyond tolerance without clipping or compressing narration", () => {
    const result = reconcileCompositionTiming(
      reconcileInput({
        sceneDurationsFrames: [150, 150],
        actualNarrationSecondsByScene: [6.0, 6.0],
      }),
    );
    // Minimum frames: ceil((0.25 + 6.0 + 0.5) * 30) = ceil(202.5) = 203 each (sum 406).
    // Min feasible: (406 - 15) / 30 = 391/30 = 13.0333s > 10 + 0.5 => infeasible.
    expect(result.feasible).toBe(false);
    expect(result.sceneDurationsFrames).toEqual([203, 203]);
    expect(result.minFeasibleSeconds).toBeCloseTo(391 / 30, 10);
    expect(result.compositionSeconds).toBeCloseTo(391 / 30, 10);
    expect(result.deviationSeconds).toBeCloseTo(391 / 30 - 10, 10);
    expect(result.withinTolerance).toBe(false);
    expect(result.overrunSeconds).toBeCloseTo(391 / 30 - 10.5, 10);
    expect(result.overrunSeconds).toBeGreaterThan(0);
    expect(result.adjustedFrames).toEqual([53, 53]);
    expect(result.reason).toMatch(/not clipped or compressed/);
    // Never truncate narration: each scene remains >= leadIn + actual + padding.
    result.sceneDurationsFrames.forEach((frames) => {
      expect(frames / 30).toBeGreaterThanOrEqual(6.75 - 1e-9);
    });
  });

  it("treats the tolerance boundary as feasible and the next frame as infeasible", () => {
    // Actual 4.75s each => required 5.5s => exactly 165 frames each; min feasible
    // = (330 - 15) / 30 = 10.5s == target + tolerance.
    const boundary = reconcileCompositionTiming(
      reconcileInput({
        actualNarrationSecondsByScene: [4.75, 4.75],
      }),
    );
    expect(boundary.feasible).toBe(true);
    expect(boundary.sceneDurationsFrames).toEqual([165, 165]);
    expect(boundary.compositionSeconds).toBe(10.5);
    expect(boundary.deviationSeconds).toBe(0.5);
    expect(boundary.withinTolerance).toBe(true);
    expect(boundary.overrunSeconds).toBe(0);
    expect(boundary.adjustedFrames).toEqual([15, 15]);
    expect(boundary.reason).toMatch(/within\s+tolerance/);

    // Actual 4.78s each => ceil(5.53 * 30) = 166 frames each; min feasible = 317/30 = 10.5667s.
    const beyond = reconcileCompositionTiming(
      reconcileInput({
        actualNarrationSecondsByScene: [4.78, 4.78],
      }),
    );
    expect(beyond.feasible).toBe(false);
    expect(beyond.sceneDurationsFrames).toEqual([166, 166]);
    expect(beyond.compositionSeconds).toBeCloseTo(317 / 30, 10);
    expect(beyond.deviationSeconds).toBeCloseTo(317 / 30 - 10, 10);
    expect(beyond.withinTolerance).toBe(false);
    expect(beyond.overrunSeconds).toBeCloseTo(317 / 30 - 10.5, 10);
    expect(beyond.overrunSeconds).toBeCloseTo(0.0666667, 6);
    expect(beyond.adjustedFrames).toEqual([16, 16]);
    expect(beyond.reason).toMatch(/not clipped or compressed/);
  });

  it("handles 24fps across the overlap formula", () => {
    // 24fps => fade overlap 12 frames. Actual 3.0s each => 0.25 + 3.0 + 0.5 = 3.75s = 90 frames.
    const fits = reconcileCompositionTiming({
      sceneDurationsFrames: [96, 96],
      actualNarrationSecondsByScene: [3.0, 3.0],
      transitionOverlapFrames: [0, 12],
      targetSeconds: 8,
      toleranceSeconds: 0.5,
      fps: 24,
    });
    // Min feasible: (180 - 12) / 24 = 7s <= 8s; target total 192 + 12 = 204 => [102, 102].
    expect(fits.feasible).toBe(true);
    expect(fits.minFeasibleSeconds).toBe(7);
    expect(fits.sceneDurationsFrames).toEqual([102, 102]);
    expect(fits.compositionSeconds).toBe(8);
    expect(fits.deviationSeconds).toBe(0);
    expect(fits.withinTolerance).toBe(true);
    expect(fits.overrunSeconds).toBe(0);
    expect(fits.adjustedFrames).toEqual([6, 6]);

    // Actual 4.0s each => 0.25 + 4.0 + 0.5 = 4.75s = 114 frames each.
    // Min feasible: (228 - 12) / 24 = 9s > 8.5s => infeasible.
    const overrun = reconcileCompositionTiming({
      sceneDurationsFrames: [96, 96],
      actualNarrationSecondsByScene: [4.0, 4.0],
      transitionOverlapFrames: [0, 12],
      targetSeconds: 8,
      toleranceSeconds: 0.5,
      fps: 24,
    });
    expect(overrun.feasible).toBe(false);
    expect(overrun.sceneDurationsFrames).toEqual([114, 114]);
    expect(overrun.compositionSeconds).toBe(9);
    expect(overrun.deviationSeconds).toBe(1);
    expect(overrun.withinTolerance).toBe(false);
    expect(overrun.overrunSeconds).toBe(0.5);
    expect(overrun.adjustedFrames).toEqual([18, 18]);
  });

  it("handles 60fps and the tolerance boundary", () => {
    // Actual 9.5s => required 10.25s => 615 frames; min feasible = 10.25s == target + tolerance (10.25s).
    const tolerance = reconcileCompositionTiming({
      sceneDurationsFrames: [500],
      actualNarrationSecondsByScene: [9.5],
      targetSeconds: 10,
      toleranceSeconds: 0.25,
      fps: 60,
    });
    expect(tolerance.feasible).toBe(true);
    expect(tolerance.sceneDurationsFrames).toEqual([615]);
    expect(tolerance.compositionSeconds).toBe(10.25);
    expect(tolerance.deviationSeconds).toBe(0.25);
    expect(tolerance.withinTolerance).toBe(true);
    expect(tolerance.overrunSeconds).toBe(0);
    expect(tolerance.adjustedFrames).toEqual([115]);
    expect(tolerance.reason).toMatch(/within\s+tolerance/);

    // Actual 8.0s => required 8.75s = 525 frames; min feasible 8.75s <= 10s.
    // Target total 600 frames => single scene grows to 600 frames.
    const target = reconcileCompositionTiming({
      sceneDurationsFrames: [500],
      actualNarrationSecondsByScene: [8.0],
      targetSeconds: 10,
      toleranceSeconds: 0.25,
      fps: 60,
    });
    expect(target.feasible).toBe(true);
    expect(target.minFeasibleSeconds).toBe(8.75);
    expect(target.sceneDurationsFrames).toEqual([600]);
    expect(target.compositionSeconds).toBe(10);
    expect(target.deviationSeconds).toBe(0);
    expect(target.withinTolerance).toBe(true);
    expect(target.adjustedFrames).toEqual([100]);
    expect(target.reason).toMatch(/Fitted to target 10\.00s/);
  });

  it("accepts scene-aligned and transition-aligned overlap arrays and ignores the first scene", () => {
    const sceneAligned = reconcileInput({
      transitionOverlapFrames: [0, 15],
      actualNarrationSecondsByScene: [4.6, 4.6],
    });
    const firstNonZero = reconcileInput({
      transitionOverlapFrames: [30, 15],
      actualNarrationSecondsByScene: [4.6, 4.6],
    });
    const transitionAligned = reconcileInput({
      transitionOverlapFrames: [15],
      actualNarrationSecondsByScene: [4.6, 4.6],
    });
    const expected = reconcileCompositionTiming(sceneAligned);
    expect(reconcileCompositionTiming(firstNonZero)).toEqual(expected);
    expect(reconcileCompositionTiming(transitionAligned)).toEqual(expected);
    expect(expected.feasible).toBe(true);
    expect(expected.sceneDurationsFrames).toEqual([161, 161]);
    expect(expected.compositionSeconds).toBeCloseTo(307 / 30, 10);

    // Omitting overlaps means no overlap at all: min feasible becomes 322/30 = 10.7333s > 10.5s.
    const noOverlaps = reconcileCompositionTiming(
      reconcileInput({
        transitionOverlapFrames: undefined,
        actualNarrationSecondsByScene: [4.6, 4.6],
      }),
    );
    expect(noOverlaps.feasible).toBe(false);
    expect(noOverlaps.sceneDurationsFrames).toEqual([161, 161]);
    expect(noOverlaps.compositionSeconds).toBeCloseTo(322 / 30, 10);
    expect(noOverlaps.overrunSeconds).toBeCloseTo(322 / 30 - 10.5, 10);
  });

  it("enforces the default 2s minimum scene and an explicit minSceneFrames", () => {
    // Default minSceneFrames = 60 at 30fps: 3 silent scenes * 60 = 180 frames = 6s.
    // Target 5s, tolerance 3s => 6s is inside tolerance: accept minimums, add no extra frames.
    const defaultMin = reconcileCompositionTiming({
      sceneDurationsFrames: [50, 50, 50],
      actualNarrationSecondsByScene: [0, 0, 0],
      targetSeconds: 5,
      toleranceSeconds: 3,
      fps: 30,
    });
    expect(defaultMin.feasible).toBe(true);
    expect(defaultMin.sceneDurationsFrames).toEqual([60, 60, 60]);
    expect(defaultMin.minFeasibleSeconds).toBe(6);
    expect(defaultMin.compositionSeconds).toBe(6);
    expect(defaultMin.deviationSeconds).toBe(1);
    expect(defaultMin.withinTolerance).toBe(true);
    expect(defaultMin.overrunSeconds).toBe(0);
    expect(defaultMin.adjustedFrames).toEqual([10, 10, 10]);
    expect(defaultMin.reason).toMatch(/within\s+tolerance/);

    // Explicit minSceneFrames 100: 2 * 100 = 200 frames = 6.6667s; target 5s + tolerance 2s = 7s.
    const explicitMin = reconcileCompositionTiming({
      sceneDurationsFrames: [90, 90],
      actualNarrationSecondsByScene: [0, 0],
      targetSeconds: 5,
      toleranceSeconds: 2,
      fps: 30,
      minSceneFrames: 100,
    });
    expect(explicitMin.feasible).toBe(true);
    expect(explicitMin.sceneDurationsFrames).toEqual([100, 100]);
    expect(explicitMin.minFeasibleSeconds).toBeCloseTo(200 / 30, 10);
    expect(explicitMin.compositionSeconds).toBeCloseTo(200 / 30, 10);
    expect(explicitMin.deviationSeconds).toBeCloseTo(200 / 30 - 5, 10);
    expect(explicitMin.withinTolerance).toBe(true);
    expect(explicitMin.overrunSeconds).toBe(0);
    expect(explicitMin.adjustedFrames).toEqual([10, 10]);
  });

  it("handles an empty scene list", () => {
    const result = reconcileCompositionTiming({
      sceneDurationsFrames: [],
      actualNarrationSecondsByScene: [],
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      fps: 30,
    });
    expect(result.sceneDurationsFrames).toEqual([]);
    expect(result.compositionSeconds).toBe(0);
    expect(result.minFeasibleSeconds).toBe(0);
    expect(result.deviationSeconds).toBe(-10);
    expect(result.withinTolerance).toBe(false);
    expect(result.feasible).toBe(true);
    expect(result.overrunSeconds).toBe(0);
    expect(result.adjustedFrames).toEqual([]);
    expect(result.reason).toMatch(/No scenes/);
  });

  it("round-trips with allocateSceneDurations when actual narration equals the estimates", () => {
    const sceneInputs = scenes(SHORT_NARRATIONS);
    const opts = options({ targetSeconds: 12 });
    const allocation = allocateSceneDurations(sceneInputs, opts);
    const overlaps = sceneInputs.map((scene) => transitionOverlapFrames(scene.transitionIn, 30));
    const result = reconcileCompositionTiming({
      sceneDurationsFrames: allocation.sceneDurationsFrames,
      actualNarrationSecondsByScene: allocation.estimatedNarrationSecondsByScene,
      transitionOverlapFrames: overlaps,
      targetSeconds: 12,
      toleranceSeconds: 0.5,
      fps: 30,
    });
    expect(result.feasible).toBe(true);
    expect(result.withinTolerance).toBe(true);
    expect(result.sceneDurationsFrames).toEqual(allocation.sceneDurationsFrames);
    expect(result.sceneDurationsFrames).toEqual([113, 124, 153]);
    expect(result.compositionSeconds).toBe(12);
    expect(result.deviationSeconds).toBe(0);
    expect(result.adjustedFrames).toEqual([0, 0, 0]);
    expect(result.minFeasibleSeconds).toBeCloseTo(5.9, 10);
    expect(result.overrunSeconds).toBe(0);
    expect(result.reason).toMatch(/Fitted to target 12\.00s/);
  });

  it("lets post-TTS reconciliation accept target+0.3s inside tolerance even when planning rejected it", () => {
    // Same scenes as the allocate "planning budget vs tolerance" case:
    // 2 x 11-word lines => estimates 4.65s each; min scene 5.4s = 162 frames.
    const narration = "one two three four five six seven eight nine ten eleven.";
    const sceneInputs = scenes([narration, narration]);
    const allocation = allocateSceneDurations(sceneInputs, options());
    expect(allocation.fitsBudget).toBe(false);
    expect(allocation.sceneDurationsFrames).toEqual([162, 162]);

    const reconciled = reconcileCompositionTiming({
      sceneDurationsFrames: allocation.sceneDurationsFrames,
      actualNarrationSecondsByScene: [4.65, 4.65],
      transitionOverlapFrames: [0, 15],
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      fps: 30,
    });
    // Min feasible composition 10.3s <= 10.5s: feasible, no extra frames, within tolerance.
    expect(reconciled.feasible).toBe(true);
    expect(reconciled.sceneDurationsFrames).toEqual([162, 162]);
    expect(reconciled.compositionSeconds).toBeCloseTo(10.3, 10);
    expect(reconciled.deviationSeconds).toBeCloseTo(0.3, 10);
    expect(reconciled.withinTolerance).toBe(true);
    expect(reconciled.overrunSeconds).toBe(0);
    expect(reconciled.adjustedFrames).toEqual([0, 0]);
  });

  it("is deterministic and does not mutate its inputs", () => {
    const input = reconcileInput({
      actualNarrationSecondsByScene: [6.0, 6.0],
    });
    const snapshot = JSON.parse(JSON.stringify(input)) as ReconcileCompositionTimingInput;
    const first = reconcileCompositionTiming(input);
    const second = reconcileCompositionTiming(input);
    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
    expect(
      first.sceneDurationsFrames.every((frames) => Number.isInteger(frames) && frames > 0),
    ).toBe(true);
  });
});

describe("timingReport", () => {
  it("reports within_target with exact deviations and a readable summary", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 7.2,
      actualNarrationSeconds: 7.4,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 10,
      finalVideoSeconds: 10,
      sceneDurationsSeconds: [3, 3, 4],
    });
    expect(report.targetSeconds).toBe(10);
    expect(report.toleranceSeconds).toBe(0.5);
    expect(report.estimatedNarrationSeconds).toBe(7.2);
    expect(report.actualNarrationSeconds).toBe(7.4);
    expect(report.plannedCompositionSeconds).toBe(10);
    expect(report.finalCompositionSeconds).toBe(10);
    expect(report.finalVideoSeconds).toBe(10);
    expect(report.plannedDeviationSeconds).toBe(0);
    expect(report.actualDeviationSeconds).toBeCloseTo(-2.6, 10); // actual narration - target
    expect(report.finalDeviationSeconds).toBe(0);
    expect(report.withinTolerance).toBe(true);
    expect(report.status).toBe("within_target");
    expect(report.summary).toBe(
      "On target: final video 10.00s vs target 10.00s (+0.00s; tolerance ±0.50s). " +
        "Narration estimated 7.20s across 3 scenes, actual 7.40s (+0.20s vs estimate; -2.60s vs target). " +
        "Planned composition 10.00s (+0.00s vs target).",
    );
  });

  it("reports within_tolerance when the final is inside tolerance but not on target", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 9,
      actualNarrationSeconds: 9.2,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 10.2,
      finalVideoSeconds: 10.2,
    });
    expect(report.status).toBe("within_tolerance");
    expect(report.withinTolerance).toBe(true);
    expect(report.plannedDeviationSeconds).toBe(0);
    expect(report.actualDeviationSeconds).toBeCloseTo(-0.8, 10);
    expect(report.finalDeviationSeconds).toBeCloseTo(0.2, 10);
    expect(report.summary).toBe(
      "Within tolerance: final video 10.20s vs target 10.00s (+0.20s; tolerance ±0.50s). " +
        "Narration estimated 9.00s, actual 9.20s (+0.20s vs estimate; -0.80s vs target). " +
        "Planned composition 10.00s (+0.00s vs target).",
    );
  });

  it("reports overrun using the final video and mentions both final durations", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 8,
      actualNarrationSeconds: 12,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 12.5,
      finalVideoSeconds: 12.667,
    });
    expect(report.status).toBe("overrun");
    expect(report.withinTolerance).toBe(false);
    expect(report.plannedDeviationSeconds).toBe(0);
    expect(report.actualDeviationSeconds).toBe(2); // actual narration - target
    expect(report.finalDeviationSeconds).toBeCloseTo(2.667, 10);
    expect(report.finalCompositionSeconds).toBe(12.5);
    expect(report.finalVideoSeconds).toBe(12.667);
    expect(report.summary).toBe(
      "Overrun: final video 12.67s (final composition 12.50s) vs target 10.00s (+2.67s; tolerance ±0.50s). " +
        "Narration estimated 8.00s, actual 12.00s (+4.00s vs estimate; +2.00s vs target). " +
        "Planned composition 10.00s (+0.00s vs target).",
    );
  });

  it("reports unknown with null withinTolerance when no final duration exists", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 7.2,
      actualNarrationSeconds: null,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: null,
      finalVideoSeconds: null,
    });
    expect(report.status).toBe("unknown");
    expect(report.withinTolerance).toBeNull();
    expect(report.finalDeviationSeconds).toBeNull();
    expect(report.actualDeviationSeconds).toBeNull();
    expect(report.plannedDeviationSeconds).toBe(0);
    expect(report.summary).toBe(
      "Timing unknown: final duration has not been measured yet (target 10.00s, tolerance ±0.50s). " +
        "Narration estimated 7.20s. Planned composition 10.00s (+0.00s vs target).",
    );
    expect(report.summary).not.toMatch(/within tolerance|on target/i);
  });

  it("keeps unknown status with measured actual narration and never claims a fit", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 7.2,
      actualNarrationSeconds: 8,
      plannedCompositionSeconds: 10.6,
      finalCompositionSeconds: null,
      finalVideoSeconds: null,
    });
    expect(report.status).toBe("unknown");
    expect(report.withinTolerance).toBeNull();
    expect(report.finalDeviationSeconds).toBeNull();
    expect(report.actualDeviationSeconds).toBe(-2);
    expect(report.plannedDeviationSeconds).toBeCloseTo(0.6, 10);
    expect(report.summary).toBe(
      "Timing unknown: final duration has not been measured yet (target 10.00s, tolerance ±0.50s). " +
        "Narration estimated 7.20s, actual 8.00s (+0.80s vs estimate; -2.00s vs target). " +
        "Planned composition 10.60s (+0.60s vs target).",
    );
    expect(report.summary).not.toMatch(/within tolerance|on target/i);
  });

  it("uses the final composition when the final video has not been measured", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 7.2,
      actualNarrationSeconds: 7.4,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 10.3,
      finalVideoSeconds: null,
    });
    expect(report.status).toBe("within_tolerance");
    expect(report.withinTolerance).toBe(true);
    expect(report.finalDeviationSeconds).toBeCloseTo(0.3, 10);
    expect(report.finalVideoSeconds).toBeNull();
    expect(report.summary).toBe(
      "Within tolerance: final composition 10.30s vs target 10.00s (+0.30s; tolerance ±0.50s). " +
        "Narration estimated 7.20s, actual 7.40s (+0.20s vs estimate; -2.60s vs target). " +
        "Planned composition 10.00s (+0.00s vs target).",
    );
  });

  it("prefers the final video over the final composition for status and deviation", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 8,
      actualNarrationSeconds: 8.2,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 10.2,
      finalVideoSeconds: 10.6,
    });
    // The composition is inside tolerance, but the measured video is not.
    expect(report.status).toBe("overrun");
    expect(report.withinTolerance).toBe(false);
    expect(report.finalDeviationSeconds).toBeCloseTo(0.6, 10);
    expect(report.summary).toBe(
      "Overrun: final video 10.60s (final composition 10.20s) vs target 10.00s (+0.60s; tolerance ±0.50s). " +
        "Narration estimated 8.00s, actual 8.20s (+0.20s vs estimate; -1.80s vs target). " +
        "Planned composition 10.00s (+0.00s vs target).",
    );
  });

  it("flags a short final as out of tolerance using the overrun status", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 6,
      actualNarrationSeconds: 6,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 8,
      finalVideoSeconds: 8,
    });
    expect(report.status).toBe("overrun");
    expect(report.withinTolerance).toBe(false);
    expect(report.finalDeviationSeconds).toBe(-2);
    expect(report.actualDeviationSeconds).toBe(-4);
    expect(report.summary).toBe(
      "Under target (out of tolerance): final video 8.00s vs target 10.00s (-2.00s; tolerance ±0.50s). " +
        "Narration estimated 6.00s, actual 6.00s (+0.00s vs estimate; -4.00s vs target). " +
        "Planned composition 10.00s (+0.00s vs target).",
    );
  });

  it("treats the tolerance boundary as inclusive and the next value as overrun", () => {
    const atBoundary = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 6,
      actualNarrationSeconds: null,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 10.5,
      finalVideoSeconds: 10.5,
    });
    expect(atBoundary.status).toBe("within_tolerance");
    expect(atBoundary.withinTolerance).toBe(true);
    expect(atBoundary.finalDeviationSeconds).toBe(0.5);
    expect(atBoundary.summary).toBe(
      "Within tolerance: final video 10.50s vs target 10.00s (+0.50s; tolerance ±0.50s). " +
        "Narration estimated 6.00s. Planned composition 10.00s (+0.00s vs target).",
    );

    const beyond = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 6,
      actualNarrationSeconds: null,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 10.51,
      finalVideoSeconds: 10.51,
    });
    expect(beyond.status).toBe("overrun");
    expect(beyond.withinTolerance).toBe(false);
    expect(beyond.finalDeviationSeconds).toBeCloseTo(0.51, 10);
    expect(beyond.summary).toMatch(
      /^Overrun: final video 10\.51s vs target 10\.00s \(\+0\.51s; tolerance ±0\.50s\)\./,
    );
  });

  it("treats a slightly short final inside tolerance as within_tolerance", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 6,
      actualNarrationSeconds: 6,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 9.8,
      finalVideoSeconds: 9.8,
    });
    expect(report.status).toBe("within_tolerance");
    expect(report.withinTolerance).toBe(true);
    expect(report.finalDeviationSeconds).toBeCloseTo(-0.2, 10);
    expect(report.summary).toBe(
      "Within tolerance: final video 9.80s vs target 10.00s (-0.20s; tolerance ±0.50s). " +
        "Narration estimated 6.00s, actual 6.00s (+0.00s vs estimate; -4.00s vs target). " +
        "Planned composition 10.00s (+0.00s vs target).",
    );
  });

  it("uses a small epsilon for within_target", () => {
    const onTarget = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 6,
      actualNarrationSeconds: null,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 10.0000004,
      finalVideoSeconds: 10.0000004,
    });
    // 0.4 microseconds is within the 1e-6s target epsilon.
    expect(onTarget.status).toBe("within_target");
    expect(onTarget.finalDeviationSeconds).toBeCloseTo(4e-7, 12);

    const slightlyOff = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 6,
      actualNarrationSeconds: null,
      plannedCompositionSeconds: 10,
      finalCompositionSeconds: 10.0004,
      finalVideoSeconds: 10.0004,
    });
    // 0.4ms is not "on target" but is well inside tolerance 0.5s.
    expect(slightlyOff.status).toBe("within_tolerance");
    expect(slightlyOff.withinTolerance).toBe(true);
    expect(slightlyOff.finalDeviationSeconds).toBeCloseTo(0.0004, 10);
  });

  it("supports a non-zero planned deviation and null actual narration", () => {
    const report = timingReport({
      targetSeconds: 10,
      toleranceSeconds: 0.5,
      estimatedNarrationSeconds: 6,
      actualNarrationSeconds: null,
      plannedCompositionSeconds: 10.4,
      finalCompositionSeconds: 10,
      finalVideoSeconds: 10,
    });
    expect(report.plannedDeviationSeconds).toBeCloseTo(0.4, 10);
    expect(report.actualDeviationSeconds).toBeNull();
    expect(report.finalDeviationSeconds).toBe(0);
    expect(report.status).toBe("within_target");
    expect(report.withinTolerance).toBe(true);
    expect(report.summary).toBe(
      "On target: final video 10.00s vs target 10.00s (+0.00s; tolerance ±0.50s). " +
        "Narration estimated 6.00s. Planned composition 10.40s (+0.40s vs target).",
    );
  });
});

describe("TIMING_DEFAULTS", () => {
  it("matches the documented defaults", () => {
    expect(TIMING_DEFAULTS).toMatchObject({
      fps: 30,
      wordsPerSecond: 2.5,
      sentencePauseSeconds: 0.25,
      clausePauseSeconds: 0.08,
      scenePaddingSeconds: 0.5,
      leadInSeconds: 0.25,
      minSceneSeconds: 2,
      maxTransitionOverlapFrames: 24,
      transitionOverlapFraction: 0.5,
      minNarrationSeconds: 0.5,
    });
  });
});
