import { describe, expect, it } from "vitest";
import { assertComposition } from "@imagineer/video-core";
import { allocateSceneIndexes, buildAssemblySpec, getSceneSlots } from "./scene-timeline";

const composition = assertComposition({
  schemaVersion: 1,
  name: "slot-test",
  width: 1920,
  height: 1080,
  fps: 30,
  scenes: [
    { id: "scene-1", durationInFrames: 90, layers: [] },
    {
      id: "scene-2",
      durationInFrames: 60,
      transitionIn: { type: "fade", durationInFrames: 10 },
      layers: [],
    },
    {
      id: "scene-3",
      durationInFrames: 30,
      transitionIn: { type: "fade", durationInFrames: 5 },
      layers: [],
    },
  ],
});

describe("scene timeline slots", () => {
  it("partitions the composition exactly at incoming transition starts", () => {
    const slots = getSceneSlots(composition);
    expect(slots.map((slot) => [slot.sceneId, slot.startFrame, slot.endFrame])).toEqual([
      ["scene-1", 0, 80],
      ["scene-2", 80, 135],
      ["scene-3", 135, 165],
    ]);
    expect(slots.reduce((sum, slot) => sum + slot.frames, 0)).toBe(165);
  });

  it("builds an assembly manifest with clips for covered scenes only", () => {
    const spec = buildAssemblySpec(composition, [
      {
        sceneId: "scene-2",
        engine: "lineart.animation",
        browserJobId: "job-2",
        storagePath: "ws/job-2.mp4",
      },
    ]);
    expect(spec).toMatchObject({
      version: 1,
      totalFrames: 165,
      fps: 30,
      width: 1920,
      height: 1080,
    });
    expect(spec.scenes.map((scene) => [scene.sceneId, scene.startFrame, scene.endFrame])).toEqual([
      ["scene-1", 0, 80],
      ["scene-2", 80, 135],
      ["scene-3", 135, 165],
    ]);
    expect(spec.scenes[1]?.clip).toEqual({
      bucket: "browser-renders",
      path: "ws/job-2.mp4",
      browserJobId: "job-2",
      engine: "lineart.animation",
    });
    expect(spec.scenes[0]?.clip).toBeUndefined();
  });

  it("rejects duplicate or unknown scene clips", () => {
    expect(() =>
      buildAssemblySpec(composition, [
        { sceneId: "scene-1", storagePath: "ws/a.mp4" },
        { sceneId: "scene-1", storagePath: "ws/b.mp4" },
      ]),
    ).toThrow(/Duplicate browser scene clip/);
    expect(() =>
      buildAssemblySpec(composition, [{ sceneId: "scene-9", storagePath: "ws/a.mp4" }]),
    ).toThrow(/not part of the composition/);
  });
});

describe("scene engine allocation", () => {
  it("splits scenes across engines and reserves the last scene for images", () => {
    expect(
      allocateSceneIndexes({
        sceneCount: 5,
        engineCount: 2,
        engineIndex: 0,
        reserveSceneForImages: true,
      }),
    ).toEqual([0, 1]);
    expect(
      allocateSceneIndexes({
        sceneCount: 5,
        engineCount: 2,
        engineIndex: 1,
        reserveSceneForImages: true,
      }),
    ).toEqual([2, 3]);
    expect(
      allocateSceneIndexes({
        sceneCount: 3,
        engineCount: 1,
        engineIndex: 0,
        reserveSceneForImages: true,
      }),
    ).toEqual([0, 1]);
  });

  it("does not reserve an image scene when there are not enough scenes", () => {
    expect(
      allocateSceneIndexes({
        sceneCount: 2,
        engineCount: 2,
        engineIndex: 0,
        reserveSceneForImages: true,
      }),
    ).toEqual([0]);
    expect(
      allocateSceneIndexes({
        sceneCount: 2,
        engineCount: 2,
        engineIndex: 1,
        reserveSceneForImages: true,
      }),
    ).toEqual([1]);
  });

  it("handles a single engine covering every scene", () => {
    expect(
      allocateSceneIndexes({
        sceneCount: 4,
        engineCount: 1,
        engineIndex: 0,
        reserveSceneForImages: false,
      }),
    ).toEqual([0, 1, 2, 3]);
  });
});
