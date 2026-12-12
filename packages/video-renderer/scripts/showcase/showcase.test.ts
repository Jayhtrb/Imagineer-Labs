import { assertComposition } from "@imagineer/video-core";
import { describe, expect, it } from "vitest";
import { renderStill } from "../../src/index";
import { buildLongform, buildScene, SHOWCASE_NAMES } from "./scenes";

describe("showcase scenes", () => {
  it("validates every proof scene", () => {
    for (const name of SHOWCASE_NAMES) {
      expect(() => assertComposition(buildScene(name)), name).not.toThrow();
    }
  });

  it("builds a 30-second longform composition", () => {
    const comp = assertComposition(buildLongform("cinematic-title", 30));
    expect(comp.scenes.length).toBe(6);
    expect(comp.scenes.every((scene) => scene.durationInFrames === 150)).toBe(true);
  });

  it("renders the same frame byte-identically twice (determinism)", async () => {
    const comp = buildScene("infographic");
    const first = await renderStill({ composition: comp, frame: 42 });
    const second = await renderStill({ composition: comp, frame: 42 });
    expect(first.equals(second)).toBe(true);
  }, 30_000);
});
