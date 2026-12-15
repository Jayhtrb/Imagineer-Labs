import { describe, expect, it } from "vitest";
import { MixedAssemblyError, parseAssemblySpec } from "./mixed-assembly";

const valid = {
  version: 1,
  totalFrames: 165,
  fps: 30,
  width: 1920,
  height: 1080,
  scenes: [
    { sceneId: "scene-1", startFrame: 0, endFrame: 80 },
    {
      sceneId: "scene-2",
      startFrame: 80,
      endFrame: 135,
      clip: { bucket: "browser-renders", path: "ws/job.mp4", browserJobId: "job" },
    },
    { sceneId: "scene-3", startFrame: 135, endFrame: 165 },
  ],
};

describe("mixed assembly manifest", () => {
  it("parses a contiguous manifest with a clip", () => {
    const spec = parseAssemblySpec(valid);
    expect(spec.totalFrames).toBe(165);
    expect(spec.scenes[1]?.clip).toMatchObject({
      bucket: "browser-renders",
      path: "ws/job.mp4",
    });
  });

  it("rejects gaps, overlaps and bad coverage", () => {
    const gap = {
      ...valid,
      scenes: [
        { sceneId: "scene-1", startFrame: 0, endFrame: 80 },
        { sceneId: "scene-2", startFrame: 85, endFrame: 165, clip: valid.scenes[1]!.clip },
      ],
    };
    expect(() => parseAssemblySpec(gap)).toThrow(/contiguous/);
    const short = { ...valid, totalFrames: 170 };
    expect(() => parseAssemblySpec(short)).toThrow(/cover 165 frames/);
  });

  it("rejects path escapes and unapproved buckets", () => {
    const escape = {
      ...valid,
      scenes: valid.scenes.map((scene, i) =>
        i === 1 ? { ...scene, clip: { bucket: "browser-renders", path: "../secret.mp4" } } : scene,
      ),
    };
    expect(() => parseAssemblySpec(escape)).toThrow(/invalid bucket or path/);
    const bucket = {
      ...valid,
      scenes: valid.scenes.map((scene, i) =>
        i === 1 ? { ...scene, clip: { bucket: "voice", path: "ws/a.mp4" } } : scene,
      ),
    };
    expect(() => parseAssemblySpec(bucket)).toThrow(/invalid bucket or path/);
  });

  it("requires at least one browser clip", () => {
    const noClips = {
      ...valid,
      scenes: valid.scenes.map(({ sceneId, startFrame, endFrame }) => ({
        sceneId,
        startFrame,
        endFrame,
      })),
    };
    expect(() => parseAssemblySpec(noClips)).toThrow(MixedAssemblyError);
    expect(() => parseAssemblySpec(noClips)).toThrow(/no browser clips/);
  });
});
