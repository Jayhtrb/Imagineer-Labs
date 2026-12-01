import { describe, expect, it } from "vitest";
import { interpolate } from "../easing";
import { assertComposition } from "../schema";
import {
  evaluateLayer,
  getActiveSubtitle,
  getAudioVolume,
  getCompositionDuration,
  getDrawProgress,
  getSceneSpans,
  getTransitionStyle,
  getVisibleCharacters,
  resolveFrame,
  sampleKeyframes,
} from "../timeline";
import { threeScenes } from "./fixtures";

describe("timeline", () => {
  const c = assertComposition(threeScenes());

  it("overlaps scenes by their transition length", () => {
    expect(getCompositionDuration(c)).toBe(30 + 30 + 20 - 10 - 5);
    expect(getSceneSpans(c).map(({ start, end }) => [start, end])).toEqual([
      [0, 30],
      [20, 50],
      [45, 65],
    ]);
  });

  it("resolves single scenes and transitions back-to-front", () => {
    expect(resolveFrame(c, 5).scenes.map((s) => s.scene.id)).toEqual(["a"]);
    const mid = resolveFrame(c, 24);
    expect(mid.scenes.map((s) => [s.scene.id, s.localFrame, s.transition?.role])).toEqual([
      ["a", 24, "out"],
      ["b", 4, "in"],
    ]);
    expect(mid.scenes[1]!.transition!.progress).toBeCloseTo(0.5);
    expect(resolveFrame(c, 30).scenes.map((s) => s.scene.id)).toEqual(["b"]);
  });

  it("clamps out-of-range frames", () => {
    expect(resolveFrame(c, -10).frame).toBe(0);
    expect(resolveFrame(c, 10_000).frame).toBe(64);
  });

  it("computes transition styles", () => {
    const fadeIn = getTransitionStyle(
      { transition: c.scenes[1]!.transitionIn!, progress: 0.25, role: "in" },
      640,
      360,
    );
    expect(fadeIn.opacity).toBe(0.25);
    const slide = c.scenes[2]!.transitionIn!;
    expect(
      getTransitionStyle({ transition: slide, progress: 0.5, role: "in" }, 640, 360).translateX,
    ).toBe(320);
    expect(
      getTransitionStyle({ transition: slide, progress: 0.5, role: "out" }, 640, 360).translateX,
    ).toBe(-320);
    const wipe = getTransitionStyle(
      {
        transition: { type: "wipe", durationInFrames: 10, direction: "right", easing: "linear" },
        progress: 0.5,
        role: "in",
      },
      640,
      360,
    );
    expect(wipe.clip).toEqual({ x: 0, y: 0, width: 320, height: 360 });
    expect(getTransitionStyle(null, 640, 360).opacity).toBe(1);
  });
});

describe("animation", () => {
  it("interpolates with clamping and easing", () => {
    expect(interpolate(5, [0, 10], [0, 100])).toBe(50);
    expect(interpolate(-5, [0, 10], [0, 100])).toBe(0);
    expect(interpolate(50, [0, 10], [0, 100])).toBe(100);
    expect(interpolate(5, [0, 10], [0, 100], "easeIn")).toBeLessThan(50);
  });

  it("samples keyframes in any order", () => {
    const kfs = [
      { frame: 10, value: 100, easing: "linear" as const },
      { frame: 0, value: 0, easing: "linear" as const },
      { frame: 20, value: 50, easing: "linear" as const },
    ];
    expect(sampleKeyframes(kfs, -1)).toBe(0);
    expect(sampleKeyframes(kfs, 5)).toBe(50);
    expect(sampleKeyframes(kfs, 15)).toBe(75);
    expect(sampleKeyframes(kfs, 99)).toBe(50);
  });

  it("evaluates visibility windows, keyframes and enter/exit presets", () => {
    const comp = assertComposition(
      threeScenes({
        scenes: [
          {
            id: "s",
            durationInFrames: 60,
            layers: [
              {
                id: "t",
                type: "text",
                text: "Hello",
                from: 10,
                durationInFrames: 30,
                x: 100,
                y: 100,
                enter: { type: "slideUp", durationInFrames: 10, easing: "linear", distance: 50 },
                exit: { type: "fade", durationInFrames: 10, easing: "linear" },
                animations: [
                  {
                    property: "rotation",
                    keyframes: [
                      { frame: 0, value: 0, easing: "linear" },
                      { frame: 20, value: 90, easing: "linear" },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    const layer = comp.scenes[0]!.layers[0]!;
    expect(evaluateLayer(layer, 9, 60)).toBeNull();
    expect(evaluateLayer(layer, 40, 60)).toBeNull();

    const entering = evaluateLayer(layer, 14, 60)!;
    expect(entering.y).toBeCloseTo(100 + 50 * 0.5);
    expect(entering.opacity).toBeCloseTo(0.5);

    const steady = evaluateLayer(layer, 25, 60)!;
    expect(steady).toMatchObject({ x: 100, y: 100, opacity: 1, rotation: 67.5 });

    const exiting = evaluateLayer(layer, 39, 60)!;
    expect(exiting.opacity).toBe(0);
  });

  it("reveals typewriter text and stroke drawing progressively", () => {
    expect(getVisibleCharacters("Hello", 0, 5)).toBe(1);
    expect(getVisibleCharacters("Hello", 4, 5)).toBe(5);
    expect(getVisibleCharacters("Hello", 0)).toBe(5);
    expect(getDrawProgress(0, 10)).toBeLessThan(0.05);
    expect(getDrawProgress(9, 10)).toBe(1);
    expect(getDrawProgress(0)).toBe(1);
  });
});

describe("subtitles and audio timing", () => {
  it("finds the active cue", () => {
    const cues = [
      { startFrame: 0, endFrame: 10, text: "a" },
      { startFrame: 10, endFrame: 20, text: "b" },
    ];
    expect(getActiveSubtitle(cues, 9)?.text).toBe("a");
    expect(getActiveSubtitle(cues, 10)?.text).toBe("b");
    expect(getActiveSubtitle(cues, 20)).toBeNull();
  });

  it("applies track fades", () => {
    const track = {
      id: "m",
      assetId: "x",
      startFrame: 10,
      trimStartSeconds: 0,
      volume: 0.8,
      fadeInFrames: 10,
      fadeOutFrames: 10,
    };
    expect(getAudioVolume(track, 5, 100)).toBe(0);
    expect(getAudioVolume(track, 15, 100)).toBeCloseTo(0.4);
    expect(getAudioVolume(track, 50, 100)).toBeCloseTo(0.8);
    expect(getAudioVolume(track, 95, 100)).toBeCloseTo(0.4);
  });
});
