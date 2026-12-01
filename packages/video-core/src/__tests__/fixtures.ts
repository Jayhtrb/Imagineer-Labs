import type { CompositionInput } from "../schema";

export function threeScenes(overrides: Partial<CompositionInput> = {}): CompositionInput {
  return {
    schemaVersion: 1,
    name: "Fixture",
    width: 640,
    height: 360,
    fps: 30,
    scenes: [
      { id: "a", durationInFrames: 30, layers: [] },
      {
        id: "b",
        durationInFrames: 30,
        transitionIn: { type: "fade", durationInFrames: 10, easing: "linear" },
        layers: [],
      },
      {
        id: "c",
        durationInFrames: 20,
        transitionIn: { type: "slide", durationInFrames: 5, direction: "left", easing: "linear" },
        layers: [],
      },
    ],
    ...overrides,
  };
}
