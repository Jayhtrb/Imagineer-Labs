import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  BLANK_LUMA_STDDEV_THRESHOLD,
  PREVIEW_FRAME_RATIO,
  analyzePngWithFfmpeg,
  analyzeRgbFrame,
  captureStudioPreview,
  previewFrameFor,
} from "./preview";

/** Builds an RGB24 buffer from [r, g, b] pixels. */
function rgb(pixels: Array<[number, number, number]>): Uint8Array {
  const out = new Uint8Array(pixels.length * 3);
  pixels.forEach(([r, g, b], index) => {
    out[index * 3] = r;
    out[index * 3 + 1] = g;
    out[index * 3 + 2] = b;
  });
  return out;
}

/** Concatenates RGB24 buffers. */
function concatRgb(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Half `a`, half `b` grey pixels: mean is (a+b)/2, population std is |a-b|/2. */
function splitGrey(a: number, b: number, perSide = 16): Uint8Array {
  return rgb([
    ...Array.from({ length: perSide }, (): [number, number, number] => [a, a, a]),
    ...Array.from({ length: perSide }, (): [number, number, number] => [b, b, b]),
  ]);
}

const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffmpegAvailable = spawnSync(FFMPEG, ["-version"], { stdio: "ignore" }).status === 0;

function makePng(lavfiSource: string): Buffer {
  const result = spawnSync(
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      lavfiSource,
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    throw new Error(`ffmpeg could not generate test PNG: ${result.stderr?.toString() ?? ""}`);
  }
  return result.stdout;
}

describe("preview frame selection", () => {
  it("targets ~35% of the duration by default", () => {
    expect(PREVIEW_FRAME_RATIO).toBe(0.35);
    expect(previewFrameFor(30)).toBe(11);
    expect(previewFrameFor(40)).toBe(14);
    expect(previewFrameFor(90)).toBe(31);
    expect(previewFrameFor(180)).toBe(63);
  });

  it("clamps to the first/last frame for tiny, single-frame and extreme ratios", () => {
    expect(previewFrameFor(1)).toBe(0);
    expect(previewFrameFor(2)).toBe(1);
    expect(previewFrameFor(3)).toBe(1);
    expect(previewFrameFor(30, 0)).toBe(0);
    expect(previewFrameFor(30, 1)).toBe(29);
    expect(previewFrameFor(30, 5)).toBe(29);
    expect(previewFrameFor(30, -1)).toBe(0);
    expect(previewFrameFor(30, Number.NaN)).toBe(11);
  });

  it("rejects invalid durations", () => {
    expect(() => previewFrameFor(0)).toThrow(/positive integer/);
    expect(() => previewFrameFor(-5)).toThrow(/positive integer/);
    expect(() => previewFrameFor(1.5)).toThrow(/positive integer/);
  });
});

describe("luminance blank-frame analysis", () => {
  it("uses a 4-level luma standard-deviation threshold", () => {
    expect(BLANK_LUMA_STDDEV_THRESHOLD).toBe(4);
  });

  it("treats flat black and flat white frames as blank", () => {
    const black = analyzeRgbFrame(
      rgb(Array.from({ length: 64 }, (): [number, number, number] => [0, 0, 0])),
    );
    expect(black).toEqual({ meanLuma: 0, lumaStdDev: 0, nonBlank: false, pixelCount: 64 });

    const white = analyzeRgbFrame(
      rgb(Array.from({ length: 36 }, (): [number, number, number] => [255, 255, 255])),
    );
    expect(white.meanLuma).toBe(255);
    expect(white.lumaStdDev).toBe(0);
    expect(white.nonBlank).toBe(false);
  });

  it("computes Rec. 709 luminance mean and population standard deviation", () => {
    // Half black, half white: mean 127.5, population std 127.5.
    const analysis = analyzeRgbFrame(
      concatRgb(
        rgb(Array.from({ length: 8 }, (): [number, number, number] => [0, 0, 0])),
        rgb(Array.from({ length: 8 }, (): [number, number, number] => [255, 255, 255])),
      ),
    );
    expect(analysis.pixelCount).toBe(16);
    expect(analysis.meanLuma).toBe(127.5);
    expect(analysis.lumaStdDev).toBe(127.5);
    expect(analysis.nonBlank).toBe(true);
  });

  it("applies the threshold inclusively at stdDev 4 and rejects 3.5", () => {
    const atThreshold = analyzeRgbFrame(splitGrey(100, 108));
    expect(atThreshold.meanLuma).toBe(104);
    expect(atThreshold.lumaStdDev).toBe(4);
    expect(atThreshold.nonBlank).toBe(true);

    const belowThreshold = analyzeRgbFrame(splitGrey(100, 107));
    expect(belowThreshold.meanLuma).toBe(103.5);
    expect(belowThreshold.lumaStdDev).toBe(3.5);
    expect(belowThreshold.nonBlank).toBe(false);
  });

  it("weights channels with Rec. 709 coefficients", () => {
    // Pure red: 0.2126 * 255 = 54.213 → 54.21. Pure blue is not equal to red.
    const red = analyzeRgbFrame(
      rgb(Array.from({ length: 10 }, (): [number, number, number] => [255, 0, 0])),
    );
    expect(red.meanLuma).toBe(54.21);
    expect(red.nonBlank).toBe(false);

    const redBlue = analyzeRgbFrame(
      concatRgb(
        rgb(Array.from({ length: 10 }, (): [number, number, number] => [255, 0, 0])),
        rgb(Array.from({ length: 10 }, (): [number, number, number] => [0, 0, 255])),
      ),
    );
    // Mean = (0.2126 + 0.0722) / 2 * 255 = 36.312 → 36.31.
    // Population std = (0.2126 - 0.0722) / 2 * 255 = 17.901 → 17.9.
    expect(redBlue.meanLuma).toBe(36.31);
    expect(redBlue.lumaStdDev).toBe(17.9);
    expect(redBlue.nonBlank).toBe(true);
  });

  it("exposes the documented limitation: a solid colour has zero luma variation", () => {
    const solidGreen = analyzeRgbFrame(
      rgb(Array.from({ length: 12 }, (): [number, number, number] => [0, 200, 0])),
    );
    expect(solidGreen.lumaStdDev).toBe(0);
    expect(solidGreen.nonBlank).toBe(false);
  });

  it("rejects empty or misaligned RGB buffers", () => {
    expect(() => analyzeRgbFrame(new Uint8Array(0))).toThrow(/RGB24/);
    expect(() => analyzeRgbFrame(new Uint8Array(4))).toThrow(/multiple of 3/);
    expect(() => analyzeRgbFrame("not bytes" as unknown as Uint8Array)).toThrow(/Uint8Array/);
  });
});

describe("ffmpeg PNG analysis failure handling", () => {
  it("reports a clear error when ffmpeg cannot be started", async () => {
    await expect(
      analyzePngWithFfmpeg(Buffer.from("not-a-png"), "/nonexistent/ffmpeg-wave12-preview"),
    ).rejects.toThrow(/Could not start ffmpeg/);
  });

  it("rejects immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      analyzePngWithFfmpeg(
        Buffer.from("not-a-png"),
        "/nonexistent/ffmpeg-wave12-preview",
        controller.signal,
      ),
    ).rejects.toThrow(/Preview canceled/);
  });
});

describe.skipIf(!ffmpegAvailable)("ffmpeg PNG analysis (integration)", () => {
  it("flags a solid-colour PNG as blank and a test pattern as non-blank", async () => {
    const blank = await analyzePngWithFfmpeg(makePng("color=c=white:s=64x36"), FFMPEG);
    expect(blank.pixelCount).toBe(64 * 36);
    expect(blank.nonBlank).toBe(false);
    expect(blank.meanLuma).toBe(255);
    expect(blank.lumaStdDev).toBe(0);

    const pattern = await analyzePngWithFfmpeg(makePng("testsrc2=s=64x36"), FFMPEG);
    expect(pattern.pixelCount).toBe(64 * 36);
    expect(pattern.nonBlank).toBe(true);
    expect(pattern.lumaStdDev).toBeGreaterThanOrEqual(BLANK_LUMA_STDDEV_THRESHOLD);
    expect(pattern.meanLuma).toBeGreaterThan(0);
    expect(pattern.meanLuma).toBeLessThan(255);
  });

  it("rejects bytes that are not a decodable image", async () => {
    await expect(analyzePngWithFfmpeg(Buffer.from("definitely not a png"), FFMPEG)).rejects.toThrow(
      /ffmpeg frame analysis/,
    );
  });
});

describe("captureStudioPreview input validation", () => {
  it("rejects an invalid scene before launching a browser", async () => {
    await expect(
      captureStudioPreview({
        scene: { html: "", width: 320, height: 180, fps: 30, durationInFrames: 30 },
      }),
    ).rejects.toThrow(/Invalid browser scene/);
  });
});
