import { describe, expect, it } from "vitest";
import { createDemoComposition } from "../demo";
import { assertComposition, parseComposition } from "../schema";
import { getCompositionDuration } from "../timeline";
import { resizeComposition, retimeComposition, setSceneDurations } from "../transform";

const demo = assertComposition(createDemoComposition());

describe("retimeComposition", () => {
  it("keeps real-world duration and stays valid", () => {
    for (const fps of [24, 25, 60]) {
      const retimed = retimeComposition(demo, fps);
      expect(retimed.fps).toBe(fps);
      const before = getCompositionDuration(demo) / demo.fps;
      const after = getCompositionDuration(retimed) / fps;
      expect(Math.abs(after - before)).toBeLessThan(0.2);
      expect(parseComposition(retimed).success).toBe(true);
    }
  });

  it("scales keyframes, subtitles and audio", () => {
    const retimed = retimeComposition(demo, 60);
    expect(retimed.subtitles[0]!.startFrame).toBe(demo.subtitles[0]!.startFrame * 2);
    expect(retimed.audio[0]!.fadeOutFrames).toBe(demo.audio[0]!.fadeOutFrames * 2);
    const kf = (c: typeof demo) =>
      c.scenes[1]!.layers.find((l) => l.id === "ball-0")!.animations[0]!.keyframes[1]!.frame;
    expect(kf(retimed)).toBe(kf(demo) * 2);
  });

  it("returns the same object when nothing changes", () => {
    expect(retimeComposition(demo, demo.fps)).toBe(demo);
  });
});

describe("resizeComposition", () => {
  it("scales uniformly and centres on a new aspect ratio", () => {
    const vertical = resizeComposition(demo, 1080, 1920);
    expect(parseComposition(vertical).success).toBe(true);
    const title = (c: typeof demo) =>
      c.scenes[0]!.layers.find((l) => l.id === "title") as Extract<
        (typeof demo)["scenes"][0]["layers"][0],
        { type: "text" }
      >;
    const s = 1080 / 1280;
    expect(title(vertical).fontSize).toBeCloseTo(title(demo).fontSize * s, 1);
    expect(title(vertical).x).toBeCloseTo(540, 0);
    expect(vertical.subtitleStyle.fontSize).toBeCloseTo(36 * s, 1);
  });

  it("scales position keyframes into the new canvas", () => {
    const big = resizeComposition(demo, 2560, 1440);
    const ball = (c: typeof demo) =>
      c.scenes[1]!.layers.find((l) => l.id === "ball-0")!.animations[0]!.keyframes[1]!.value;
    expect(ball(big)).toBeCloseTo(ball(demo) * 2, 1);
  });
});

describe("setSceneDurations", () => {
  it("updates durations and clamps transitions", () => {
    const updated = setSceneDurations(demo, { shapes: 0.2 });
    expect(updated.scenes[1]!.durationInFrames).toBe(6);
    expect(updated.scenes[1]!.transitionIn!.durationInFrames).toBeLessThanOrEqual(6);
    expect(updated.scenes[2]!.transitionIn!.durationInFrames).toBeLessThanOrEqual(6);
    expect(parseComposition(updated).success).toBe(true);
  });
});
