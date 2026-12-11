import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertComposition,
  getCompositionDuration,
  toSrt,
  type Composition,
} from "@imagineer/video-core";
import { renderFrameToSvg } from "@imagineer/video-react/server";
import { Resvg, type ResvgRenderOptions } from "@resvg/resvg-js";
import { inlineImageAssets, loadAudioAsset, type AssetPolicy } from "./assets";
import { RenderError } from "./errors";
import { createFramePool, defaultWorkerCount } from "./pool";
import { buildFfmpegArgs, type AudioInput, type EncodeOptions } from "./ffmpeg";
import { resolveFontFiles } from "./fonts";

export interface RenderProgress {
  frame: number;
  totalFrames: number;
  /** 0–1 */
  progress: number;
}

export interface RenderVideoOptions extends EncodeOptions {
  /** Untrusted input is validated before rendering. */
  composition: unknown;
  output: string;
  ffmpegPath?: string;
  fontFiles?: string[];
  assets?: AssetPolicy;
  signal?: AbortSignal;
  onProgress?: (progress: RenderProgress) => void;
  /** Render only the first N frames (previews, tests). */
  maxFrames?: number;
  /** Parallel rasterizer workers (1 = sequential). Defaults to a CPU-based value. */
  workerCount?: number;
}

function resolveWorkerCount(options: RenderVideoOptions): number {
  if (typeof options.workerCount === "number") return options.workerCount;
  const fromEnv = Number.parseInt(process.env.RENDER_WORKERS ?? "", 10);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return defaultWorkerCount();
}

export interface RenderResult {
  output: string;
  frames: number;
  durationSeconds: number;
  renderMs: number;
}

export { RenderError };

function rasterOptions(fontFiles: string[], width: number): ResvgRenderOptions {
  return {
    fitTo: { mode: "width", value: width },
    font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Inter" },
    imageRendering: 0,
    shapeRendering: 2,
    textRendering: 1,
  };
}

/** Rasterizes one frame to RGBA pixels. */
export function rasterizeFrame(
  composition: Composition,
  frame: number,
  fontFiles: string[],
): Buffer {
  const svg = renderFrameToSvg(composition, frame);
  return new Resvg(svg, rasterOptions(fontFiles, composition.width)).render().pixels;
}

/** Renders one frame to PNG (thumbnails, posters, visual tests). */
export async function renderStill({
  composition: input,
  frame,
  fontFiles,
  assets,
}: {
  composition: unknown;
  frame: number;
  fontFiles?: string[];
  assets?: AssetPolicy;
}): Promise<Buffer> {
  const composition = await inlineImageAssets(assertComposition(input), assets);
  const svg = renderFrameToSvg(composition, frame);
  return new Resvg(svg, rasterOptions(resolveFontFiles(fontFiles), composition.width))
    .render()
    .asPng();
}

/** Renders a composition to an H.264/AAC MP4 with a soft subtitle track. */
export async function renderVideo(options: RenderVideoOptions): Promise<RenderResult> {
  const started = performance.now();
  const parsed = assertComposition(options.composition);
  const composition = await inlineImageAssets(parsed, options.assets);
  const fontFiles = resolveFontFiles(options.fontFiles);
  const fullDuration = getCompositionDuration(composition);
  const totalFrames = Math.min(fullDuration, options.maxFrames ?? fullDuration);
  const workDir = await mkdtemp(join(tmpdir(), "imagineer-render-"));

  try {
    const audio: AudioInput[] = [];
    for (const track of composition.audio) {
      const asset = composition.assets[track.assetId];
      if (!asset) continue;
      const path = join(workDir, `audio-${track.id}.bin`);
      await writeFile(path, await loadAudioAsset(asset, options.assets));
      audio.push({ track, path });
    }

    let subtitlesPath: string | null = null;
    if (composition.subtitles.length > 0) {
      subtitlesPath = join(workDir, "subtitles.srt");
      await writeFile(subtitlesPath, toSrt(composition), "utf8");
    }

    const workers = resolveWorkerCount(options);
    const parallel = workers > 1 && totalFrames >= 24 && !options.signal?.aborted;
    const args = buildFfmpegArgs({
      composition,
      durationInFrames: totalFrames,
      output: options.output,
      audio,
      subtitlesPath,
      options,
    });

    const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";
    if (parallel) {
      const pool = createFramePool(composition, fontFiles, workers);
      try {
        await encode(
          ffmpegPath,
          args,
          async (write) => {
            let written = 0;
            for await (const buffer of pool.frames(totalFrames, options.signal)) {
              if (options.signal?.aborted) throw new RenderError("Render canceled.");
              await write(buffer);
              written += 1;
              options.onProgress?.({
                frame: written,
                totalFrames,
                progress: written / totalFrames,
              });
            }
          },
          options.signal,
        );
      } finally {
        await pool.close();
      }
    } else {
      await encode(
        ffmpegPath,
        args,
        async (write) => {
          for (let frame = 0; frame < totalFrames; frame++) {
            if (options.signal?.aborted) throw new RenderError("Render canceled.");
            await write(rasterizeFrame(composition, frame, fontFiles));
            options.onProgress?.({
              frame: frame + 1,
              totalFrames,
              progress: (frame + 1) / totalFrames,
            });
          }
        },
        options.signal,
      );
    }

    return {
      output: options.output,
      frames: totalFrames,
      durationSeconds: totalFrames / composition.fps,
      renderMs: Math.round(performance.now() - started),
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Spawns ffmpeg and streams frames into stdin with backpressure. */
function encode(
  ffmpegPath: string,
  args: string[],
  produce: (write: (chunk: Buffer) => Promise<void>) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(error);
    };

    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on("error", (error) =>
      fail(new RenderError(`Could not start ffmpeg (${ffmpegPath}): ${error.message}`)),
    );
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolve();
      else
        reject(
          new RenderError(
            `ffmpeg exited with code ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
    child.stdin.on("error", () => {
      // EPIPE: ffmpeg exited early; the close handler reports why.
    });
    signal?.addEventListener("abort", () => fail(new RenderError("Render canceled.")), {
      once: true,
    });

    const write = (chunk: Buffer) =>
      new Promise<void>((ok) => {
        if (child.stdin.write(chunk)) ok();
        else child.stdin.once("drain", () => ok());
      });

    produce(write)
      .then(() => child.stdin.end())
      .catch((error: unknown) =>
        fail(error instanceof Error ? error : new RenderError(String(error))),
      );
  });
}
