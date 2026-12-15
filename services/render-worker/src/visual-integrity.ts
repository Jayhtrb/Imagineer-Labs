import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Final-MP4 visual integrity validation for the render worker.
 *
 * Samples the finished video at fixed ratios of its duration, decodes each
 * sample to a 64x36 RGB frame with ffmpeg, and checks pixel statistics:
 *  - blank/black frames (luma stdDev < 4 or mean luma < 3) → `blank_frame`
 *  - frozen video where every consecutive sample pair is identical
 *    (mean absolute RGB diff < 0.8 on a 0–255 scale) → `static_video`
 *  - low overall motion (max diff < 2) → warning `low_motion`
 *
 * Per-frame holds and hard cuts between distinct static scenes are allowed as
 * long as at least one sampled pair progresses. Findings are recorded in
 * `render_jobs.media_probe` as `visualIntegrity`; the QA gate decides what to
 * reject.
 */

export const VISUAL_DEFAULT_RATIOS = [0.04, 0.18, 0.35, 0.62, 0.9] as const;
export const VISUAL_FRAME_WIDTH = 64;
export const VISUAL_FRAME_HEIGHT = 36;
export const VISUAL_FRAME_BYTES = VISUAL_FRAME_WIDTH * VISUAL_FRAME_HEIGHT * 3;
/** Frames with luma stdDev below this are blank (solid-colour) frames. */
export const VISUAL_BLANK_STDDEV_THRESHOLD = 4;
/** Frames with mean luma below this are black frames. */
export const VISUAL_BLACK_MEAN_THRESHOLD = 3;
/** Mean absolute RGB diff below this (0–255) counts as an identical pair. */
export const VISUAL_FROZEN_DIFF_THRESHOLD = 0.8;
/** Progressed videos whose maximum pair diff is below this get a low-motion warning. */
export const VISUAL_LOW_MOTION_WARNING_THRESHOLD = 2;
/** Longest edge (px) of the QA stills exported for vision critique; 16:9 → 960x540. */
export const QA_FRAME_MAX_EDGE = 960;

export interface VisualIntegrityIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

export interface VisualFrameSample {
  /** Sampling position as a fraction of the video duration. */
  ratio: number;
  /** Position of this sample in the (sorted) sample list, starting at 0. */
  index: number;
  /** Video frame number nearest to the sampled position. */
  frame: number;
  meanLuma: number;
  lumaStdDev: number;
  nonBlank: boolean;
  /** Mean absolute RGB diff from the previous sampled frame; null for the first. */
  diffFromPrevious: number | null;
  /**
   * Additive (set by the render worker, not by validateVisualIntegrity): the
   * storage bucket holding a full-size QA PNG exported at this sample frame.
   * Present only when the QA frame was exported and uploaded successfully.
   */
  storageBucket?: string;
  /** Additive: storage path of the QA PNG inside `storageBucket`. */
  storagePath?: string;
}

export interface VisualMotionSummary {
  progressed: boolean;
  maxDiff: number;
  minDiff: number;
  identicalPairs: number;
}

export interface VisualIntegrityResult {
  ok: boolean;
  errors: VisualIntegrityIssue[];
  warnings: VisualIntegrityIssue[];
  frames: VisualFrameSample[];
  motion: VisualMotionSummary;
  issues: VisualIntegrityIssue[];
  probedAt: string;
}

export interface VisualIntegrityOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  signal?: AbortSignal;
  /** Sampling positions in (0–1); sorted ascending. Default VISUAL_DEFAULT_RATIOS. */
  ratios?: number[];
}

const FFPROBE_BUFFER_LIMIT_BYTES = 16 * 1024 * 1024;
const FRAME_BUFFER_LIMIT_BYTES = 128 * 1024;
const QA_PNG_BUFFER_LIMIT_BYTES = 32 * 1024 * 1024;
const MAX_FRAME_SAMPLES = 32;
const PNG_SIGNATURE_HEX = "89504e470d0a1a0a";

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function round2(value: number): number {
  return round(value, 2);
}

function round3(value: number): number {
  return round(value, 3);
}

function resolveFfmpegPath(configured?: string): string {
  return configured?.trim() || process.env.FFMPEG_PATH?.trim() || "ffmpeg";
}

function resolveFfprobePath(configured: string | undefined, ffmpegPath: string): string {
  const explicit = configured?.trim() || process.env.FFPROBE_PATH?.trim();
  if (explicit) return explicit;
  if (ffmpegPath.includes("/") || ffmpegPath.includes("\\")) {
    const sibling = join(
      dirname(ffmpegPath),
      process.platform === "win32" ? "ffprobe.exe" : "ffprobe",
    );
    if (existsSync(sibling)) return sibling;
  }
  return "ffprobe";
}

function runCapture(
  binary: string,
  args: string[],
  options: { signal?: AbortSignal; maxBytes: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error("Visual integrity probe canceled."));
      return;
    }
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let total = 0;
    let stderr = "";
    let settled = false;

    const cleanup = () => options.signal?.removeEventListener("abort", onAbort);
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill("SIGKILL");
      reject(error);
    };
    const onAbort = () => fail(new Error("Visual integrity probe canceled."));
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > options.maxBytes) {
        fail(new Error(`${binary} output exceeded ${options.maxBytes} bytes.`));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on("error", (error) =>
      fail(new Error(`Could not start ${binary}: ${error.message}`)),
    );
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code !== 0) {
        reject(
          new Error(
            `${binary} exited with code ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`,
          ),
        );
        return;
      }
      resolve(Buffer.concat(chunks));
    });
  });
}

interface FfprobeVideoStream {
  codec_type?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
}

interface FfprobeVideoJson {
  streams?: FfprobeVideoStream[];
  format?: { duration?: string };
}

function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [num, den] = rate.split("/").map(Number);
  if (!num || !Number.isFinite(num)) return 0;
  if (!den || !Number.isFinite(den) || den === 0) return num;
  return num / den;
}

/** Normalises and sorts sampling ratios into (0–1); invalid input → defaults. */
export function normalizeRatios(ratios: number[] | undefined): number[] {
  const source =
    ratios && ratios.length > 0 ? ratios : [...VISUAL_DEFAULT_RATIOS];
  const cleaned = source
    .filter((ratio) => Number.isFinite(ratio))
    .map((ratio) => Math.min(1, Math.max(0, ratio)))
    .slice(0, MAX_FRAME_SAMPLES)
    .sort((a, b) => a - b);
  return cleaned.length > 0 ? cleaned : [...VISUAL_DEFAULT_RATIOS];
}

/**
 * Pure frame statistics: Rec. 709 luma mean/stdDev on 0–255 and blankness.
 * A frame is blank when luma variation is below VISUAL_BLANK_STDDEV_THRESHOLD
 * (a solid-colour frame) or when mean luma is below VISUAL_BLACK_MEAN_THRESHOLD
 * (a black frame).
 */
export function analyzeVisualFrame(rgb: Uint8Array): {
  meanLuma: number;
  lumaStdDev: number;
  nonBlank: boolean;
} {
  if (!(rgb instanceof Uint8Array) || rgb.length === 0 || rgb.length % 3 !== 0) {
    throw new Error(
      `analyzeVisualFrame requires non-empty RGB24 bytes, got ${rgb.length} bytes.`,
    );
  }
  const pixelCount = rgb.length / 3;
  let sum = 0;
  let sumSquares = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    const luma = 0.2126 * rgb[i]! + 0.7152 * rgb[i + 1]! + 0.0722 * rgb[i + 2]!;
    sum += luma;
    sumSquares += luma * luma;
  }
  const mean = sum / pixelCount;
  const variance = Math.max(0, sumSquares / pixelCount - mean * mean);
  const stdDev = Math.sqrt(variance);
  const nonBlank =
    stdDev >= VISUAL_BLANK_STDDEV_THRESHOLD && mean >= VISUAL_BLACK_MEAN_THRESHOLD;
  return {
    meanLuma: round2(mean),
    lumaStdDev: round2(stdDev),
    nonBlank,
  };
}

/** Mean absolute per-channel RGB difference between two equal RGB24 frames (0–255). */
export function meanAbsoluteRgbDiff(previous: Uint8Array, next: Uint8Array): number {
  if (previous.length !== next.length || previous.length === 0) {
    throw new Error(
      `meanAbsoluteRgbDiff requires two non-empty frames of equal size (${previous.length} vs ${next.length}).`,
    );
  }
  let total = 0;
  for (let i = 0; i < previous.length; i++) {
    total += Math.abs(previous[i]! - next[i]!);
  }
  return total / previous.length;
}

/** Structured result recorded when the visual probe itself could not run. */
export function visualProbeFailure(error: unknown): VisualIntegrityResult {
  const message = error instanceof Error ? error.message : String(error);
  const issue: VisualIntegrityIssue = {
    severity: "error",
    code: "visual_probe_failed",
    message: `Visual integrity probe failed: ${message}`.slice(0, 1200),
    detail: { error: message.slice(0, 500) },
  };
  return {
    ok: false,
    errors: [issue],
    warnings: [],
    frames: [],
    motion: { progressed: false, maxDiff: 0, minDiff: 0, identicalPairs: 0 },
    issues: [issue],
    probedAt: new Date().toISOString(),
  };
}

interface VideoInfo {
  durationSeconds: number;
  fps: number;
}

async function probeVideoFile(
  file: string,
  ffprobePath: string,
  signal?: AbortSignal,
): Promise<VideoInfo> {
  const raw = await runCapture(
    ffprobePath,
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
    { signal, maxBytes: FFPROBE_BUFFER_LIMIT_BYTES },
  );
  const parsed = JSON.parse(raw.toString()) as FfprobeVideoJson;
  const videos = (parsed.streams ?? []).filter((stream) => stream.codec_type === "video");
  const video = videos[0];
  if (!video) throw new Error("File has no video stream.");
  const formatDuration = Number.parseFloat(parsed.format?.duration ?? "");
  const streamDuration = Number.parseFloat(video.duration ?? "");
  const durationSeconds =
    (Number.isFinite(formatDuration) && formatDuration > 0 ? formatDuration : 0) ||
    (Number.isFinite(streamDuration) && streamDuration > 0 ? streamDuration : 0);
  if (!(durationSeconds > 0)) throw new Error("Could not determine the video duration.");
  const fps = parseRate(video.avg_frame_rate) || parseRate(video.r_frame_rate);
  return { durationSeconds, fps };
}

async function extractSampleFrame(
  file: string,
  targetSeconds: number,
  ffmpegPath: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const rgb = await runCapture(
    ffmpegPath,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      targetSeconds.toFixed(3),
      "-i",
      file,
      "-an",
      "-sn",
      "-dn",
      "-map",
      "0:v:0",
      "-frames:v",
      "1",
      "-vf",
      `scale=${VISUAL_FRAME_WIDTH}:${VISUAL_FRAME_HEIGHT},format=rgb24`,
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { signal, maxBytes: FRAME_BUFFER_LIMIT_BYTES },
  );
  if (rgb.length !== VISUAL_FRAME_BYTES) {
    throw new Error(
      `Expected ${VISUAL_FRAME_BYTES} RGB bytes for one 64x36 frame, got ${rgb.length}.`,
    );
  }
  return rgb;
}

export interface QaFrameOptions {
  ffmpegPath?: string;
  signal?: AbortSignal;
  /** Longest edge in pixels; defaults to QA_FRAME_MAX_EDGE (960). */
  maxEdge?: number;
}

/**
 * Decodes one full-size PNG still at `seconds` from the final video for the
 * delivery-QA vision critique. The frame is scaled to fit a square of
 * `maxEdge` (so 16:9 → 960x540, 9:16 → 540x960, 1:1 → 960x960) with the
 * original aspect ratio preserved. Returns the PNG bytes; throws on
 * ffmpeg/decode failure (the worker treats that as a warning only).
 */
export async function extractQaFramePng(
  file: string,
  seconds: number,
  options: QaFrameOptions = {},
): Promise<Buffer> {
  const ffmpegPath = resolveFfmpegPath(options.ffmpegPath);
  const maxEdge = Math.max(
    64,
    Math.min(2048, Math.round(options.maxEdge ?? QA_FRAME_MAX_EDGE)),
  );
  const targetSeconds = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const png = await runCapture(
    ffmpegPath,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      targetSeconds.toFixed(3),
      "-i",
      file,
      "-an",
      "-sn",
      "-dn",
      "-map",
      "0:v:0",
      "-frames:v",
      "1",
      "-vf",
      `scale=${maxEdge}:${maxEdge}:force_original_aspect_ratio=decrease`,
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ],
    { signal: options.signal, maxBytes: QA_PNG_BUFFER_LIMIT_BYTES },
  );
  if (
    png.length < 8 ||
    png.subarray(0, 8).toString("hex") !== PNG_SIGNATURE_HEX
  ) {
    throw new Error(
      `ffmpeg did not return a valid PNG frame at ${targetSeconds.toFixed(3)}s (${png.length} bytes).`,
    );
  }
  return png;
}

/**
 * Validates the visual content of a final rendered MP4: blank/black frames,
 * frozen video and motion. Never throws for probe/ffmpeg failures — they
 * become `visual_probe_failed` with `ok: false`; the caller records the
 * result rather than failing the job.
 */
export async function validateVisualIntegrity(
  file: string,
  options: VisualIntegrityOptions = {},
): Promise<VisualIntegrityResult> {
  const ffmpegPath = resolveFfmpegPath(options.ffmpegPath);
  const ffprobePath = resolveFfprobePath(options.ffprobePath, ffmpegPath);
  const signal = options.signal;
  const ratios = normalizeRatios(options.ratios);

  try {
    const video = await probeVideoFile(file, ffprobePath, signal);
    const errors: VisualIntegrityIssue[] = [];
    const warnings: VisualIntegrityIssue[] = [];
    const sampled: Array<{
      ratio: number;
      index: number;
      frame: number;
      rgb: Buffer;
      meanLuma: number;
      lumaStdDev: number;
      nonBlank: boolean;
    }> = [];
    const failures: string[] = [];
    const totalFrames =
      video.fps > 0 ? Math.max(1, Math.ceil(video.durationSeconds * video.fps)) : 0;

    // Sample the frames concurrently: each ffmpeg call is an independent short
    // seek, and total probe latency is dominated by the slowest one.
    const samples = await Promise.all(
      ratios.map(async (ratio, index) => {
        const frame =
          video.fps > 0
            ? Math.min(
                Math.max(0, Math.round(ratio * video.durationSeconds * video.fps)),
                Math.max(0, totalFrames - 1),
              )
            : 0;
        const targetSeconds =
          video.fps > 0 ? frame / video.fps : ratio * video.durationSeconds;
        try {
          const rgb = await extractSampleFrame(file, targetSeconds, ffmpegPath, signal);
          const stats = analyzeVisualFrame(rgb);
          return {
            ok: true as const,
            sample: {
              ratio,
              index,
              frame,
              rgb,
              meanLuma: stats.meanLuma,
              lumaStdDev: stats.lumaStdDev,
              nonBlank: stats.nonBlank,
            },
          };
        } catch (error) {
          return {
            ok: false as const,
            failure: `ratio ${ratio}: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }),
    );
    for (const result of samples) {
      if (result.ok) sampled.push(result.sample);
      else failures.push(result.failure);
    }

    if (sampled.length === 0) {
      errors.push({
        severity: "error",
        code: "visual_probe_failed",
        message: `No sample frames could be extracted from the video (${failures[0] ?? "unknown error"}).`,
        detail: { failures: failures.slice(0, 5), ratios },
      });
    } else if (failures.length > 0) {
      errors.push({
        severity: "error",
        code: "visual_probe_failed",
        message: `Could not extract ${failures.length} of ${ratios.length} sample frame(s) (${failures[0]}).`,
        detail: { failures: failures.slice(0, 5), ratios },
      });
    }

    const frames: VisualFrameSample[] = sampled.map((sample, index) => {
      const previous = index > 0 ? sampled[index - 1] : undefined;
      return {
        ratio: round3(sample.ratio),
        index: sample.index,
        frame: sample.frame,
        meanLuma: sample.meanLuma,
        lumaStdDev: sample.lumaStdDev,
        nonBlank: sample.nonBlank,
        diffFromPrevious:
          previous === undefined ? null : round3(meanAbsoluteRgbDiff(previous.rgb, sample.rgb)),
      };
    });

    // ── Blank / black frames ─────────────────────────────────────────────
    // A single blank sample strictly inside an otherwise non-blank, progressing
    // video can be a one-frame cut/transition boundary (e.g. the first frame of
    // a browser clip after a hard cut). It is reported as an explicit WARNING;
    // opening/closing blanks or two-or-more blank samples remain errors, so a
    // blank/black scene or a broken opening/closing still fails validation.
    const blankSamples = sampled.filter((sample) => !sample.nonBlank);
    const isolatedInteriorBlank =
      blankSamples.length === 1 &&
      sampled.length >= 4 &&
      blankSamples[0]!.index > 0 &&
      blankSamples[0]!.index < sampled.length - 1;
    for (const sample of sampled) {
      if (sample.nonBlank) continue;
      const reason =
        sample.lumaStdDev < VISUAL_BLANK_STDDEV_THRESHOLD
          ? `luma stdDev ${sample.lumaStdDev.toFixed(2)} < ${VISUAL_BLANK_STDDEV_THRESHOLD}`
          : `mean luma ${sample.meanLuma.toFixed(2)} < ${VISUAL_BLACK_MEAN_THRESHOLD}`;
      const issue: VisualIntegrityIssue = {
        severity: isolatedInteriorBlank ? "warning" : "error",
        code: "blank_frame",
        message: isolatedInteriorBlank
          ? `One sampled frame at ${(sample.ratio * 100).toFixed(0)}% (frame ${sample.frame}) is blank/black (${reason}); the other sampled frames are non-blank and the video progresses — treated as a single-frame cut/transition boundary (warning, not a blank scene).`
          : `Sampled frame at ${(sample.ratio * 100).toFixed(0)}% (frame ${sample.frame}) is blank/black (${reason}).`,
        detail: {
          ratio: round3(sample.ratio),
          index: sample.index,
          frame: sample.frame,
          meanLuma: sample.meanLuma,
          lumaStdDev: sample.lumaStdDev,
          isolatedInterior: isolatedInteriorBlank,
        },
      };
      if (isolatedInteriorBlank) warnings.push(issue);
      else errors.push(issue);
    }

    // ── Motion ───────────────────────────────────────────────────────────
    const diffs = frames
      .map((frame) => frame.diffFromPrevious)
      .filter((diff): diff is number => diff !== null);
    const maxDiff = diffs.length > 0 ? round3(Math.max(...diffs)) : 0;
    const minDiff = diffs.length > 0 ? round3(Math.min(...diffs)) : 0;
    const identicalPairs = diffs.filter(
      (diff) => diff < VISUAL_FROZEN_DIFF_THRESHOLD,
    ).length;
    const progressed = diffs.length > 0 && maxDiff >= VISUAL_FROZEN_DIFF_THRESHOLD;
    const motion: VisualMotionSummary = {
      progressed,
      maxDiff,
      minDiff,
      identicalPairs,
    };

    if (frames.length < 2) {
      if (sampled.length > 0) {
        errors.push({
          severity: "error",
          code: "visual_probe_failed",
          message: "Fewer than two frames were sampled; motion could not be evaluated.",
          detail: { sampledFrames: frames.length, ratios },
        });
      }
    } else if (!progressed) {
      errors.push({
        severity: "error",
        code: "static_video",
        message: `The video appears frozen: all ${diffs.length} sampled frame pairs are effectively identical (max mean RGB diff ${maxDiff.toFixed(2)}/255 < ${VISUAL_FROZEN_DIFF_THRESHOLD}).`,
        detail: {
          maxDiff,
          minDiff,
          identicalPairs,
          pairs: diffs.length,
          diffs,
        },
      });
    } else if (maxDiff < VISUAL_LOW_MOTION_WARNING_THRESHOLD) {
      warnings.push({
        severity: "warning",
        code: "low_motion",
        message: `The video shows little motion across the sampled frames (max mean RGB diff ${maxDiff.toFixed(2)}/255).`,
        detail: { maxDiff, minDiff, diffs },
      });
    }

    const issues = [...errors, ...warnings];
    return {
      ok: errors.length === 0,
      errors,
      warnings,
      frames,
      motion,
      issues,
      probedAt: new Date().toISOString(),
    };
  } catch (error) {
    return visualProbeFailure(error);
  }
}
