import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MixedAssemblyError,
  assembleMixedVideo,
  parseAssemblySpec,
  planAssemblyBoundaries,
  xfadeTransitionFor,
  type AssemblySpec,
} from "./mixed-assembly";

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

const CLIP = { bucket: "browser-renders", path: "ws/a.mp4", browserJobId: "clip" };

/** Parses a manifest built from scene descriptors (fps 30 by default). */
function manifest(
  scenes: Array<Record<string, unknown>>,
  totalFrames: number,
  overrides: Record<string, unknown> = {},
): AssemblySpec {
  return parseAssemblySpec({
    version: 1,
    totalFrames,
    fps: 30,
    width: 160,
    height: 90,
    scenes,
    ...overrides,
  });
}

describe("mixed assembly manifest", () => {
  it("parses a contiguous manifest with a clip", () => {
    const spec = parseAssemblySpec(valid);
    expect(spec.totalFrames).toBe(165);
    expect(spec.scenes[1]?.clip).toMatchObject({
      bucket: "browser-renders",
      path: "ws/job.mp4",
    });
    // Legacy manifests carry no transitions, and the planner keeps the old
    // concat-only behavior for every boundary.
    expect(spec.scenes.every((scene) => scene.transitionIn === undefined)).toBe(true);
    expect(planAssemblyBoundaries(spec).map((plan) => plan.mode)).toEqual(["concat", "concat"]);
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

  it("normalises optional transitions: first scene ignored, cut removed, values rounded", () => {
    const spec = manifest(
      [
        {
          sceneId: "a",
          startFrame: 0,
          endFrame: 30,
          // First scene's transitionIn is ignored entirely (no previous scene).
          transitionIn: { type: "fade", durationInFrames: 10 },
        },
        { sceneId: "b", startFrame: 30, endFrame: 60, clip: CLIP },
        {
          sceneId: "c",
          startFrame: 60,
          endFrame: 90,
          transitionIn: { type: " WIPE ", durationInFrames: 12.4 },
        },
        {
          sceneId: "d",
          startFrame: 90,
          endFrame: 120,
          transitionIn: { type: "cut", durationInFrames: 8 },
        },
        {
          sceneId: "e",
          startFrame: 120,
          endFrame: 150,
          transitionIn: { type: "dissolve", durationInFrames: 6 },
        },
      ],
      150,
    );
    expect(spec.scenes[0]?.transitionIn).toBeUndefined();
    expect(spec.scenes[1]?.transitionIn).toBeUndefined();
    expect(spec.scenes[2]?.transitionIn).toEqual({ type: "wipe", durationInFrames: 12 });
    expect(spec.scenes[3]?.transitionIn).toBeUndefined();
    // Unknown types are preserved so the planner can fall back to `fade`.
    expect(spec.scenes[4]?.transitionIn).toEqual({ type: "dissolve", durationInFrames: 6 });
  });

  it("rejects malformed transitions", () => {
    const badValues: unknown[] = [
      "fade",
      42,
      { durationInFrames: 10 },
      { type: "", durationInFrames: 10 },
      { type: 7, durationInFrames: 10 },
      { type: "fade" },
      { type: "fade", durationInFrames: "10" },
      { type: "fade", durationInFrames: Number.NaN },
      { type: "fade", durationInFrames: null },
    ];
    for (const transitionIn of badValues) {
      expect(() =>
        manifest(
          [
            { sceneId: "a", startFrame: 0, endFrame: 30 },
            { sceneId: "b", startFrame: 30, endFrame: 60, clip: CLIP, transitionIn },
          ],
          60,
        ),
      ).toThrow(MixedAssemblyError);
    }
  });

  it("maps composition transition types to local ffmpeg xfade transitions", () => {
    expect(xfadeTransitionFor("fade")).toBe("fade");
    expect(xfadeTransitionFor("wipe")).toBe("wipeleft");
    expect(xfadeTransitionFor("slide")).toBe("slideleft");
    expect(xfadeTransitionFor("zoom")).toBe("zoomin");
    expect(xfadeTransitionFor(" FADE ")).toBe("fade");
    // Unknown/unsupported types fall back to fade.
    expect(xfadeTransitionFor("dissolve")).toBe("fade");
  });
});

describe("mixed assembly boundary planning", () => {
  it("xfades only clip-touching boundaries, clamps duration and extends the outgoing tail", () => {
    const spec = manifest(
      [
        { sceneId: "s1", startFrame: 0, endFrame: 60 },
        {
          sceneId: "s2",
          startFrame: 60,
          endFrame: 120,
          // Base→base: transition ignored (already baked into the base render).
          transitionIn: { type: "fade", durationInFrames: 10 },
        },
        {
          sceneId: "s3",
          startFrame: 120,
          endFrame: 180,
          clip: CLIP,
          // Base→clip: xfade 10 frames at the original boundary (120).
          transitionIn: { type: "fade", durationInFrames: 10 },
        },
        {
          sceneId: "s4",
          startFrame: 180,
          endFrame: 240,
          clip: CLIP,
          // Cut: no xfade.
          transitionIn: { type: "cut", durationInFrames: 8 },
        },
        {
          sceneId: "s5",
          startFrame: 240,
          endFrame: 300,
          // Clip→base: requested 100 frames but adjacent slots are 60 → clamped.
          transitionIn: { type: "zoom", durationInFrames: 100 },
        },
      ],
      300,
    );
    expect(planAssemblyBoundaries(spec)).toEqual([
      {
        index: 1,
        mode: "concat",
        transition: null,
        frames: 0,
        offsetFrames: 60,
        outgoingTailFrames: 0,
      },
      {
        index: 2,
        mode: "xfade",
        transition: "fade",
        frames: 10,
        offsetFrames: 120,
        outgoingTailFrames: 10,
      },
      {
        index: 3,
        mode: "concat",
        transition: null,
        frames: 0,
        offsetFrames: 180,
        outgoingTailFrames: 0,
      },
      {
        index: 4,
        mode: "xfade",
        transition: "zoomin",
        frames: 60,
        offsetFrames: 240,
        outgoingTailFrames: 60,
      },
    ]);
  });

  it("treats unknown transition types as fade at clip boundaries", () => {
    const spec = manifest(
      [
        { sceneId: "s1", startFrame: 0, endFrame: 30 },
        {
          sceneId: "s2",
          startFrame: 30,
          endFrame: 60,
          clip: CLIP,
          transitionIn: { type: "dissolve", durationInFrames: 8 },
        },
      ],
      60,
    );
    expect(planAssemblyBoundaries(spec)).toEqual([
      {
        index: 1,
        mode: "xfade",
        transition: "fade",
        frames: 8,
        offsetFrames: 30,
        outgoingTailFrames: 8,
      },
    ]);
  });

  it("skips transitions shorter than 2 frames or on slots shorter than 2 frames", () => {
    const shortDuration = manifest(
      [
        { sceneId: "s1", startFrame: 0, endFrame: 30 },
        {
          sceneId: "s2",
          startFrame: 30,
          endFrame: 60,
          clip: CLIP,
          transitionIn: { type: "fade", durationInFrames: 1 },
        },
      ],
      60,
    );
    expect(planAssemblyBoundaries(shortDuration)[0]).toMatchObject({
      mode: "concat",
      frames: 0,
      outgoingTailFrames: 0,
    });

    // A 2-frame transition is allowed when both adjacent slots are >= 2 frames.
    const twoFrames = manifest(
      [
        { sceneId: "s1", startFrame: 0, endFrame: 10 },
        {
          sceneId: "s2",
          startFrame: 10,
          endFrame: 20,
          clip: CLIP,
          transitionIn: { type: "slide", durationInFrames: 2 },
        },
      ],
      20,
    );
    expect(planAssemblyBoundaries(twoFrames)[0]).toMatchObject({
      mode: "xfade",
      transition: "slideleft",
      frames: 2,
      outgoingTailFrames: 2,
    });

    // One-frame slots cannot hold a 2-frame xfade or tail clone → concat.
    const tinySlots = manifest(
      [
        { sceneId: "s1", startFrame: 0, endFrame: 1 },
        {
          sceneId: "s2",
          startFrame: 1,
          endFrame: 2,
          clip: CLIP,
          transitionIn: { type: "fade", durationInFrames: 10 },
        },
      ],
      2,
    );
    expect(planAssemblyBoundaries(tinySlots)[0]).toMatchObject({
      mode: "concat",
      frames: 0,
      outgoingTailFrames: 0,
    });
  });

  it("ignores the first scene's transition and negative durations", () => {
    const spec = manifest(
      [
        {
          sceneId: "s1",
          startFrame: 0,
          endFrame: 30,
          transitionIn: { type: "fade", durationInFrames: 10 },
        },
        {
          sceneId: "s2",
          startFrame: 30,
          endFrame: 60,
          clip: CLIP,
          transitionIn: { type: "fade", durationInFrames: -5 },
        },
      ],
      60,
    );
    expect(spec.scenes[0]?.transitionIn).toBeUndefined();
    expect(spec.scenes[1]?.transitionIn).toEqual({ type: "fade", durationInFrames: 0 });
    expect(planAssemblyBoundaries(spec)[0]).toMatchObject({ mode: "concat" });
  });
});

// ── Real-ffmpeg smoke test ───────────────────────────────────────────────────

const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";
const hasMediaTools =
  spawnSync(FFMPEG, ["-version"], { stdio: "ignore" }).status === 0 &&
  spawnSync(FFPROBE, ["-version"], { stdio: "ignore" }).status === 0;

function runFfmpeg(args: string[]): void {
  const result = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed: ${result.stderr || result.status}`);
  }
}

function clipDb(clipPath: string, clipBytes: Buffer): SupabaseClient {
  return {
    storage: {
      from: (bucket: string) => ({
        download: async (requested: string) => {
          if (bucket !== "browser-renders" || requested !== clipPath) {
            return { data: null, error: { message: "not found" } };
          }
          return { data: new Blob([new Uint8Array(clipBytes)]), error: null };
        },
      }),
    },
  } as unknown as SupabaseClient;
}

const WIDTH = 160;
const HEIGHT = 90;
const FRAME_RGB_BYTES = WIDTH * HEIGHT * 3;
const TOTAL_FRAMES = 120; // 4 scenes × 30 frames at 30 fps = 4 s

function decodeFrames(file: string): Buffer {
  const result = spawnSync(
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      file,
      "-vf",
      `scale=${WIDTH}:${HEIGHT},format=rgb24`,
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(`frame decode failed: ${result.stderr.toString()}`);
  return result.stdout;
}

interface MeanColor {
  r: number;
  g: number;
  b: number;
}

function frameMean(rgb: Buffer, frame: number): MeanColor {
  const start = frame * FRAME_RGB_BYTES;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = start; i < start + FRAME_RGB_BYTES; i += 3) {
    r += rgb[i]!;
    g += rgb[i + 1]!;
    b += rgb[i + 2]!;
  }
  const pixels = WIDTH * HEIGHT;
  return { r: r / pixels, g: g / pixels, b: b / pixels };
}

describe.skipIf(!hasMediaTools)(
  "mixed assembly with cross-engine transitions (real ffmpeg smoke)",
  () => {
    let dir = "";

    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "mixed-assembly-test-"));
    });

    afterAll(async () => {
      if (dir) await rm(dir, { recursive: true, force: true });
    });

    it("xfades only clip-touching boundaries, keeps the total frame count and copies audio", async () => {
      // Base render: 4 one-second solid slots (black, green, blue, white) + 4 s tone.
      const baseFile = join(dir, "base.mp4");
      runFfmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=160x90:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x00c000:s=160x90:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x0000d0:s=160x90:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "color=c=white:s=160x90:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=4",
        "-filter_complex",
        "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]",
        "-map",
        "[v]",
        "-map",
        "4:a",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-t",
        "4",
        baseFile,
      ]);

      // Browser clip for slot 3: 1 s solid red (replaces base blue).
      const clipFile = join(dir, "clip.mp4");
      runFfmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=160x90:r=30:d=1",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-t",
        "1",
        clipFile,
      ]);
      const clipBytes = await readFile(clipFile);

      const scenes = [
        { sceneId: "s1", startFrame: 0, endFrame: 30 }, // base black
        {
          sceneId: "s2",
          startFrame: 30,
          endFrame: 60,
          // Base→base fade: must be ignored (base already has its own cut here).
          transitionIn: { type: "fade", durationInFrames: 10 },
        }, // base green
        {
          sceneId: "s3",
          startFrame: 60,
          endFrame: 90,
          clip: { bucket: "browser-renders", path: "ws/clip.mp4", browserJobId: "clip-job" },
          // Base→clip fade over 10 frames at the original boundary (frame 60).
          transitionIn: { type: "fade", durationInFrames: 10 },
        }, // clip red
        {
          sceneId: "s4",
          startFrame: 90,
          endFrame: 120,
          // Clip→base wipe over 12 frames at the original boundary (frame 90).
          transitionIn: { type: "wipe", durationInFrames: 12 },
        }, // base white
      ];
      const db = clipDb("ws/clip.mp4", clipBytes);

      // ── Transition manifest ────────────────────────────────────────────────
      const transitioned = await assembleMixedVideo({
        db,
        workspaceId: "ws",
        baseFile,
        assembly: {
          version: 1,
          totalFrames: TOTAL_FRAMES,
          fps: 30,
          width: WIDTH,
          height: HEIGHT,
          scenes,
        },
        workDir: join(dir, "work-transition"),
        ffmpegPath: FFMPEG,
        jobWidth: WIDTH,
        jobHeight: HEIGHT,
        jobFps: 30,
        jobDurationInFrames: TOTAL_FRAMES,
      });
      expect(transitioned.clipsUsed).toBe(1);
      expect(transitioned.probe.width).toBe(WIDTH);
      expect(transitioned.probe.height).toBe(HEIGHT);
      expect(transitioned.probe.fps).toBeCloseTo(30, 2);
      // Total duration is unchanged: 120 frames / 30 fps = 4.0 s.
      expect(transitioned.probe.durationSeconds).toBeCloseTo(4, 2);
      expect(transitioned.probe.videoStreams).toBe(1);
      // Audio from input 0 is copied through untouched.
      expect(transitioned.probe.audioStreams).toBe(1);

      const rgb = decodeFrames(transitioned.path);
      expect(rgb.length).toBe(TOTAL_FRAMES * FRAME_RGB_BYTES);

      // s1: still black at the start (no timeline shift).
      const start = frameMean(rgb, 5);
      expect(start.r).toBeLessThan(25);
      expect(start.g).toBeLessThan(25);
      expect(start.b).toBeLessThan(25);

      // s2: base→base boundary at frame 30 is a hard cut (fade ignored):
      // frame 35 is already pure green.
      const green = frameMean(rgb, 35);
      expect(green.g).toBeGreaterThan(150);
      expect(green.r).toBeLessThan(50);
      expect(green.b).toBeLessThan(60);

      // Fade at frame 60–70: frame 65 (halfway) blends green (outgoing cloned
      // tail) with red (incoming clip slot), so neither channel is pure.
      const fade = frameMean(rgb, 65);
      expect(fade.r).toBeGreaterThan(40);
      expect(fade.g).toBeGreaterThan(40);
      expect(fade.b).toBeLessThan(60);

      // Clip slot settles to pure red by frame 80 (fade ended at 70).
      const red = frameMean(rgb, 80);
      expect(red.r).toBeGreaterThan(180);
      expect(red.g).toBeLessThan(60);
      expect(red.b).toBeLessThan(60);

      // Wipe at frame 90–102: frame 95 is part red / part white.
      const wipe = frameMean(rgb, 95);
      expect(wipe.r).toBeGreaterThan(150);
      expect(wipe.g).toBeGreaterThan(25);
      expect(wipe.g).toBeLessThan(230);
      expect(wipe.b).toBeGreaterThan(25);
      expect(wipe.b).toBeLessThan(230);

      // Base slot 4 settles to white and the output still ends at frame 119.
      const white = frameMean(rgb, 115);
      expect(white.r).toBeGreaterThan(220);
      expect(white.g).toBeGreaterThan(220);
      expect(white.b).toBeGreaterThan(220);

      // ── Legacy manifest (no transitions): old concat path ──────────────────
      const legacy = await assembleMixedVideo({
        db,
        workspaceId: "ws",
        baseFile,
        assembly: {
          version: 1,
          totalFrames: TOTAL_FRAMES,
          fps: 30,
          width: WIDTH,
          height: HEIGHT,
          scenes: [
            { sceneId: "s1", startFrame: 0, endFrame: 30 },
            { sceneId: "s2", startFrame: 30, endFrame: 60 },
            {
              sceneId: "s3",
              startFrame: 60,
              endFrame: 90,
              clip: { bucket: "browser-renders", path: "ws/clip.mp4", browserJobId: "clip-job" },
            },
            { sceneId: "s4", startFrame: 90, endFrame: 120 },
          ],
        },
        workDir: join(dir, "work-legacy"),
        ffmpegPath: FFMPEG,
        jobWidth: WIDTH,
        jobHeight: HEIGHT,
        jobFps: 30,
        jobDurationInFrames: TOTAL_FRAMES,
      });
      expect(legacy.probe.durationSeconds).toBeCloseTo(4, 2);
      expect(legacy.probe.audioStreams).toBe(1);
      const legacyRgb = decodeFrames(legacy.path);
      expect(legacyRgb.length).toBe(TOTAL_FRAMES * FRAME_RGB_BYTES);
      // Hard cuts everywhere: frame 65 is pure red (clip), frame 95 pure white.
      const legacyRed = frameMean(legacyRgb, 65);
      expect(legacyRed.r).toBeGreaterThan(180);
      expect(legacyRed.g).toBeLessThan(60);
      expect(legacyRed.b).toBeLessThan(60);
      const legacyWhite = frameMean(legacyRgb, 95);
      expect(legacyWhite.r).toBeGreaterThan(220);
      expect(legacyWhite.g).toBeGreaterThan(220);
      expect(legacyWhite.b).toBeGreaterThan(220);
    }, 60_000);
  },
);
