import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  VISUAL_BLANK_STDDEV_THRESHOLD,
  VISUAL_DEFAULT_RATIOS,
  VISUAL_FROZEN_DIFF_THRESHOLD,
  analyzeVisualFrame,
  meanAbsoluteRgbDiff,
  normalizeRatios,
  validateVisualIntegrity,
  visualProbeFailure,
  type VisualIntegrityResult,
} from "./visual-integrity";
import { processNextJob } from "./worker";

const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";
const hasTools =
  spawnSync(FFMPEG, ["-version"], { stdio: "ignore" }).status === 0 &&
  spawnSync(FFPROBE, ["-version"], { stdio: "ignore" }).status === 0;

function errorCodes(result: VisualIntegrityResult): string[] {
  return result.errors.map((issue) => issue.code);
}

function warningCodes(result: VisualIntegrityResult): string[] {
  return result.warnings.map((issue) => issue.code);
}

/** Builds RGB24 bytes from [r, g, b] pixels. */
function rgb(pixels: Array<[number, number, number]>): Uint8Array {
  const out = new Uint8Array(pixels.length * 3);
  pixels.forEach(([r, g, b], index) => {
    out[index * 3] = r;
    out[index * 3 + 1] = g;
    out[index * 3 + 2] = b;
  });
  return out;
}

function splitGrey(a: number, b: number, perSide = 32): Uint8Array {
  return rgb([
    ...Array.from({ length: perSide }, (): [number, number, number] => [a, a, a]),
    ...Array.from({ length: perSide }, (): [number, number, number] => [b, b, b]),
  ]);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

describe("visual frame statistics (pure)", () => {
  it("treats flat black and flat colour frames as blank", () => {
    const black = analyzeVisualFrame(rgb(Array.from({ length: 64 }, (): [number, number, number] => [0, 0, 0])));
    expect(black).toEqual({ meanLuma: 0, lumaStdDev: 0, nonBlank: false });

    const grey = analyzeVisualFrame(rgb(Array.from({ length: 36 }, (): [number, number, number] => [128, 128, 128])));
    expect(grey.meanLuma).toBe(128);
    expect(grey.lumaStdDev).toBe(0);
    expect(grey.nonBlank).toBe(false);
  });

  it("computes Rec. 709 luma mean/std and applies the stdDev threshold", () => {
    const half = analyzeVisualFrame(
      concatBytes(
        rgb(Array.from({ length: 8 }, (): [number, number, number] => [0, 0, 0])),
        rgb(Array.from({ length: 8 }, (): [number, number, number] => [255, 255, 255])),
      ),
    );
    expect(half).toEqual({ meanLuma: 127.5, lumaStdDev: 127.5, nonBlank: true });

    // Mean 104, population std exactly 4 → non-blank (threshold is inclusive).
    const atThreshold = analyzeVisualFrame(splitGrey(100, 108));
    expect(atThreshold.meanLuma).toBe(104);
    expect(atThreshold.lumaStdDev).toBe(4);
    expect(atThreshold.nonBlank).toBe(true);

    const belowThreshold = analyzeVisualFrame(splitGrey(100, 107));
    expect(belowThreshold.lumaStdDev).toBe(3.5);
    expect(belowThreshold.nonBlank).toBe(false);
    expect(VISUAL_BLANK_STDDEV_THRESHOLD).toBe(4);
  });

  it("flags a frame with high variance but near-black mean luma as blank", () => {
    // One white pixel and 127 black pixels: stdDev ~22, but mean ~1.99 < 3.
    const pixels: Array<[number, number, number]> = [[255, 255, 255]];
    for (let i = 1; i < 128; i++) pixels.push([0, 0, 0]);
    const analysis = analyzeVisualFrame(rgb(pixels));
    expect(analysis.meanLuma).toBeLessThan(3);
    expect(analysis.lumaStdDev).toBeGreaterThan(4);
    expect(analysis.nonBlank).toBe(false);
  });

  it("weights channels with Rec. 709 coefficients", () => {
    const red = analyzeVisualFrame(rgb(Array.from({ length: 10 }, (): [number, number, number] => [255, 0, 0])));
    expect(red.meanLuma).toBe(54.21);
    expect(red.nonBlank).toBe(false);
  });

  it("rejects empty or misaligned RGB buffers", () => {
    expect(() => analyzeVisualFrame(new Uint8Array(0))).toThrow(/RGB24/);
    expect(() => analyzeVisualFrame(new Uint8Array(4))).toThrow(/RGB24/);
  });
});

describe("frame difference and ratio helpers (pure)", () => {
  it("computes mean absolute per-channel RGB differences", () => {
    const black = rgb([[0, 0, 0], [0, 0, 0]]);
    const white = rgb([[255, 255, 255], [255, 255, 255]]);
    expect(meanAbsoluteRgbDiff(black, black)).toBe(0);
    expect(meanAbsoluteRgbDiff(black, white)).toBe(255);

    const halfChanged = rgb([[255, 255, 255], [0, 0, 0]]);
    expect(meanAbsoluteRgbDiff(black, halfChanged)).toBe(127.5);

    const grey = rgb([[10, 20, 30], [40, 50, 60]]);
    const other = rgb([[0, 20, 20], [50, 50, 70]]);
    // |10| + |0| + |10| + |10| + |0| + |10| = 40 over 6 channels.
    expect(meanAbsoluteRgbDiff(grey, other)).toBeCloseTo(40 / 6, 5);
  });

  it("rejects mismatched or empty frames", () => {
    expect(() => meanAbsoluteRgbDiff(new Uint8Array(0), new Uint8Array(0))).toThrow(/equal size/);
    expect(
      () => meanAbsoluteRgbDiff(new Uint8Array(3), new Uint8Array(6)),
    ).toThrow(/equal size/);
  });

  it("normalises, clamps and sorts sampling ratios", () => {
    expect([...VISUAL_DEFAULT_RATIOS]).toEqual([0.04, 0.18, 0.35, 0.62, 0.9]);
    expect(normalizeRatios(undefined)).toEqual([0.04, 0.18, 0.35, 0.62, 0.9]);
    expect(normalizeRatios([0.9, 0.1, 0.5])).toEqual([0.1, 0.5, 0.9]);
    expect(normalizeRatios([2, -1, 0.5, Number.NaN])).toEqual([0, 0.5, 1]);
    expect(normalizeRatios([])).toEqual([0.04, 0.18, 0.35, 0.62, 0.9]);
    expect(normalizeRatios([Number.NaN])).toEqual([0.04, 0.18, 0.35, 0.62, 0.9]);
  });

  it("produces a structured probe failure shape", () => {
    const failure = visualProbeFailure(new Error("boom"));
    expect(failure.ok).toBe(false);
    expect(failure.errors).toHaveLength(1);
    expect(failure.errors[0]).toMatchObject({ severity: "error", code: "visual_probe_failed" });
    expect(failure.issues).toEqual(failure.errors);
    expect(failure.frames).toEqual([]);
    expect(failure.motion).toEqual({
      progressed: false,
      maxDiff: 0,
      minDiff: 0,
      identicalPairs: 0,
    });
    expect(typeof failure.probedAt).toBe("string");
  });
});

describe("visual integrity with an unreadable file (no tools needed)", () => {
  it("returns visual_probe_failed instead of throwing", async () => {
    const result = await validateVisualIntegrity("/tmp/definitely-missing-wave13-video.mp4");
    expect(result.ok).toBe(false);
    expect(result.errors.map((issue) => issue.code)).toEqual(["visual_probe_failed"]);
    expect(result.issues).toEqual(result.errors);
    expect(result.frames).toEqual([]);
  });
});

const EXPECTED_FRAMES = [7, 32, 63, 112, 162];

function makeVideo(dir: string, name: string, args: string[]): string {
  const output = join(dir, `${name}.mp4`);
  const result = spawnSync(
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...args,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-t",
      "6",
      output,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed: ${result.stderr || result.status}`);
  }
  return output;
}

describe.skipIf(!hasTools)("visual integrity (real ffmpeg fixtures)", () => {
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "visual-integrity-test-"));
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("passes a moving test pattern", async () => {
    const file = makeVideo(dir, "moving", ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=6"]);
    const result = await validateVisualIntegrity(file, {
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.issues).toEqual([]);
    expect(result.frames).toHaveLength(5);
    expect(result.frames.map((frame) => frame.ratio)).toEqual([0.04, 0.18, 0.35, 0.62, 0.9]);
    expect(result.frames.map((frame) => frame.index)).toEqual([0, 1, 2, 3, 4]);
    expect(result.frames.map((frame) => frame.frame)).toEqual(EXPECTED_FRAMES);
    expect(result.frames[0]?.diffFromPrevious).toBeNull();
    for (const frame of result.frames) {
      expect(frame.nonBlank).toBe(true);
      expect(frame.lumaStdDev).toBeGreaterThanOrEqual(VISUAL_BLANK_STDDEV_THRESHOLD);
      expect(frame.meanLuma).toBeGreaterThan(3);
    }
    for (const frame of result.frames.slice(1)) {
      expect(frame.diffFromPrevious).not.toBeNull();
      expect(frame.diffFromPrevious!).toBeGreaterThan(VISUAL_FROZEN_DIFF_THRESHOLD);
    }
    expect(result.motion.progressed).toBe(true);
    expect(result.motion.maxDiff).toBeGreaterThan(2);
    expect(result.motion.minDiff).toBeGreaterThan(0.8);
    expect(result.motion.identicalPairs).toBe(0);
    expect(typeof result.probedAt).toBe("string");
  }, 20_000);

  it("flags every sampled frame of a black video as blank_frame", async () => {
    const file = makeVideo(dir, "black", ["-f", "lavfi", "-i", "color=c=black:s=160x90:r=30:d=6"]);
    const result = await validateVisualIntegrity(file, { ffmpegPath: FFMPEG, ffprobePath: FFPROBE });

    expect(result.ok).toBe(false);
    const codes = errorCodes(result);
    expect(codes.filter((code) => code === "blank_frame")).toHaveLength(5);
    expect(codes).toContain("static_video");
    expect(result.frames.every((frame) => !frame.nonBlank)).toBe(true);
    expect(result.frames.every((frame) => frame.meanLuma === 0 && frame.lumaStdDev === 0)).toBe(true);
    expect(result.motion.progressed).toBe(false);
    expect(result.motion.maxDiff).toBe(0);
    expect(result.motion.identicalPairs).toBe(4);
  }, 20_000);

  it("flags an identical static colour video as static_video (and blank)", async () => {
    const file = makeVideo(dir, "static-colour", [
      "-f",
      "lavfi",
      "-i",
      "color=c=0x3060c0:s=160x90:r=30:d=6",
    ]);
    const result = await validateVisualIntegrity(file, { ffmpegPath: FFMPEG, ffprobePath: FFPROBE });

    expect(result.ok).toBe(false);
    const codes = errorCodes(result);
    expect(codes).toContain("static_video");
    expect(codes).toContain("blank_frame");
    expect(result.motion.progressed).toBe(false);
    expect(result.frames.every((frame) => frame.lumaStdDev === 0)).toBe(true);
    expect(result.frames.every((frame) => frame.nonBlank === false)).toBe(true);
  }, 20_000);

  it("flags a frozen textured video as static_video without blank frames", async () => {
    const file = makeVideo(dir, "static-bars", [
      "-f",
      "lavfi",
      "-i",
      "smptebars=s=160x90:r=30:d=6",
    ]);
    const result = await validateVisualIntegrity(file, { ffmpegPath: FFMPEG, ffprobePath: FFPROBE });

    expect(result.ok).toBe(false);
    expect(errorCodes(result)).toEqual(["static_video"]);
    expect(warningCodes(result)).toEqual([]);
    expect(result.frames.every((frame) => frame.nonBlank)).toBe(true);
    expect(result.motion.progressed).toBe(false);
    expect(result.motion.maxDiff).toBeLessThan(VISUAL_FROZEN_DIFF_THRESHOLD);
    expect(result.motion.identicalPairs).toBe(4);
  }, 20_000);

  it("accepts a hard cut between two distinct static halves as progressed", async () => {
    const file = makeVideo(dir, "hard-cut", [
      "-f",
      "lavfi",
      "-i",
      "smptebars=s=160x90:r=30:d=3",
      "-f",
      "lavfi",
      "-i",
      "rgbtestsrc=s=160x90:r=30:d=3",
      "-filter_complex",
      "[0:v][1:v]concat=n=2:v=1:a=0[v]",
      "-map",
      "[v]",
    ]);
    const result = await validateVisualIntegrity(file, { ffmpegPath: FFMPEG, ffprobePath: FFPROBE });

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.motion.progressed).toBe(true);
    // Frames 0–2 sample the first static half, frames 3–4 the second.
    expect(result.motion.identicalPairs).toBe(3);
    expect(result.motion.minDiff).toBeLessThan(VISUAL_FROZEN_DIFF_THRESHOLD);
    expect(result.motion.maxDiff).toBeGreaterThan(50);
    expect(result.frames[0]?.diffFromPrevious).toBeNull();
    expect(result.frames[3]?.diffFromPrevious).toBeGreaterThan(50);
    expect(result.frames[0]?.meanLuma).toBeCloseTo(result.frames[2]!.meanLuma, 1);
    expect(result.frames[3]?.meanLuma).toBeCloseTo(result.frames[4]!.meanLuma, 1);
    expect(result.frames[0]?.meanLuma).not.toBeCloseTo(result.frames[3]!.meanLuma, 1);
    expect(result.frames.every((frame) => frame.nonBlank)).toBe(true);
  }, 20_000);

  it("honours a custom, unsorted ratio list", async () => {
    const file = makeVideo(dir, "moving-custom", [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=160x90:r=30:d=6",
    ]);
    const result = await validateVisualIntegrity(file, {
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
      ratios: [0.9, 0.1, 0.5],
    });
    expect(result.ok).toBe(true);
    expect(result.frames.map((frame) => frame.ratio)).toEqual([0.1, 0.5, 0.9]);
    expect(result.frames.map((frame) => frame.index)).toEqual([0, 1, 2]);
    expect(result.frames.map((frame) => frame.frame)).toEqual([18, 90, 162]);
    expect(result.motion.progressed).toBe(true);
  }, 20_000);

  it("returns visual_probe_failed for a non-video file", async () => {
    const result = await validateVisualIntegrity(join(dir, "missing.mp4"));
    expect(result.ok).toBe(false);
    expect(result.errors.map((issue) => issue.code)).toEqual(["visual_probe_failed"]);
  });
});

// ── Worker wiring ────────────────────────────────────────────────────────────

const WS = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";

// A moving shape on a dark background, 3 s at 10 fps: non-blank and progressing,
// with no audio tracks, rendered by the real video renderer.
const movingSpec = {
  schemaVersion: 1,
  name: "Integrity wiring",
  width: 96,
  height: 54,
  fps: 10,
  scenes: [
    {
      id: "a",
      durationInFrames: 30,
      background: "#102030",
      layers: [
        {
          id: "box",
          type: "shape",
          shape: "rect",
          width: 20,
          height: 20,
          fill: "#ff7a1a",
          x: 14,
          y: 27,
          animations: [
            {
              property: "x",
              keyframes: [
                { frame: 0, value: 14 },
                { frame: 29, value: 82 },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe.skipIf(!hasTools)("render worker records integrity in media_probe", () => {
  it("stores audioIntegrity and visualIntegrity alongside the output probe", async () => {
    const probeUpdates: Record<string, unknown>[] = [];
    const uploads: string[] = [];
    const rpc = vi.fn(async (name: string) => {
      switch (name) {
        case "claim_render_job":
          return {
            data: [{ id: JOB, workspace_id: WS, spec: movingSpec, attempts: 1 }],
            error: null,
          };
        case "update_render_job_progress":
          return { data: true, error: null };
        case "complete_render_job":
        case "fail_render_job":
          return { data: true, error: null };
        default:
          throw new Error(`unexpected rpc ${name}`);
      }
    });
    const db = {
      rpc,
      from: (table: string) => {
        if (table !== "render_jobs") throw new Error(`unexpected table ${table}`);
        return {
          update: (patch: Record<string, unknown>) => {
            probeUpdates.push(patch);
            return { eq: async () => ({ error: null }) };
          },
        };
      },
      storage: {
        from: (bucket: string) => {
          if (bucket !== "renders") throw new Error(`unexpected bucket ${bucket}`);
          return {
            upload: async (path: string) => {
              uploads.push(path);
              return { error: null };
            },
          };
        },
      },
    };

    const outcome = await processNextJob(
      db as unknown as SupabaseClient,
      { workerId: "integrity-worker", staleSeconds: 900, assetHosts: [], ffmpegPath: FFMPEG },
      () => {},
    );

    expect(outcome).toMatchObject({ status: "succeeded", jobId: JOB });
    expect(uploads).toEqual([`${WS}/${JOB}.mp4`, `${WS}/${JOB}.png`]);
    expect(probeUpdates).toHaveLength(1);
    const mediaProbe = probeUpdates[0]?.media_probe as Record<string, unknown>;
    expect(mediaProbe).toMatchObject({
      durationSeconds: expect.any(Number),
      videoStreams: 1,
      audioStreams: 0,
    });

    const audioIntegrity = mediaProbe.audioIntegrity as {
      ok: boolean;
      errors: Array<{ code: string }>;
      warnings: Array<{ code: string }>;
      audioStreams: number;
      expectedNarrationWindows: unknown[];
    };
    expect(audioIntegrity.ok).toBe(true);
    expect(audioIntegrity.errors).toEqual([]);
    expect(audioIntegrity.warnings.map((issue) => issue.code)).toEqual(["audio_stream_missing"]);
    expect(audioIntegrity.audioStreams).toBe(0);
    expect(audioIntegrity.expectedNarrationWindows).toEqual([]);

    const visualIntegrity = mediaProbe.visualIntegrity as {
      ok: boolean;
      errors: Array<{ code: string }>;
      warnings: Array<{ code: string }>;
      motion: { progressed: boolean; maxDiff: number };
      frames: Array<{ nonBlank: boolean }>;
    };
    expect(visualIntegrity.ok).toBe(true);
    expect(visualIntegrity.errors).toEqual([]);
    expect(visualIntegrity.motion.progressed).toBe(true);
    expect(visualIntegrity.motion.maxDiff).toBeGreaterThan(0.8);
    expect(visualIntegrity.frames.length).toBe(5);
    expect(visualIntegrity.frames.every((frame) => frame.nonBlank)).toBe(true);

    // Integrity findings never alter render success semantics.
    const completeCall = rpc.mock.calls.find(([name]) => name === "complete_render_job");
    expect(completeCall).toBeDefined();
    expect(rpc.mock.calls.some(([name]) => name === "fail_render_job")).toBe(false);
  }, 30_000);
});

describe("wave 1.3 isolated interior blank sample policy", () => {
  it("warns for a single interior blank sample in an otherwise progressing video", async () => {
    if (!hasTools) return;
    const localDir = await mkdtemp(join(tmpdir(), "visual-integrity-isolated-"));
    try {
      const file = makeVideo(localDir, "isolated-blank", [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:r=30:d=6",
        "-vf",
        "drawbox=enable='between(t,2.0,2.2)':x=0:y=0:w=iw:h=ih:color=black:t=fill",
        "-t",
        "6",
      ]);
      const result = await validateVisualIntegrity(file, {
        ffmpegPath: FFMPEG,
        ffprobePath: FFPROBE,
      });
      // Only the 35% sample (frame 63, 2.1s) is black; opening/early/late/closing
      // samples are non-blank and the video progresses.
      expect(result.frames.filter((frame) => !frame.nonBlank)).toHaveLength(1);
      expect(result.ok).toBe(true);
      expect(errorCodes(result)).toEqual([]);
      expect(warningCodes(result)).toContain("blank_frame");
      expect(warningCodes(result)).not.toContain("static_video");
    } finally {
      await rm(localDir, { recursive: true, force: true });
    }
  }, 30_000);
});
