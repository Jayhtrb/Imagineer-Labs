import { spawn } from "node:child_process";
import { assertBrowserScene, type BrowserScene } from "@imagineer/scene-core";
import { chromium, type Browser, type Page } from "playwright";

export interface BrowserRenderProgress {
  frame: number;
  totalFrames: number;
  progress: number;
}

export interface BrowserRenderOptions {
  /** Untrusted input — validated before rendering. */
  scene: unknown;
  /** Absolute path for the output MP4. */
  output: string;
  ffmpegPath?: string;
  chromiumPath?: string;
  signal?: AbortSignal;
  onProgress?: (progress: BrowserRenderProgress) => void;
  /** Render only the first N frames (previews / tests). */
  maxFrames?: number;
  /** libx264 CRF (0–51, lower = higher quality). Default 23. */
  crf?: number;
  /** libx264 preset. Default "fast". */
  preset?: "ultrafast" | "superfast" | "veryfast" | "faster" | "fast" | "medium" | "slow";
}

export interface BrowserRenderResult {
  output: string;
  frames: number;
  durationSeconds: number;
  renderMs: number;
}

export class BrowserRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserRenderError";
  }
}

/**
 * Builds FFmpeg args that read a sequence of PNG frames from stdin
 * (image2pipe demuxer) and encode to H.264 MP4.
 */
function buildFfmpegArgs({
  width,
  height,
  fps,
  durationInFrames,
  output,
  crf = 23,
  preset = "fast",
}: {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  output: string;
  crf?: number;
  preset?: string;
}): string[] {
  void width; void height; // dimensions come from the PNG stream itself
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    // Read PNG frames from stdin
    "-f",
    "image2pipe",
    "-vcodec",
    "png",
    "-framerate",
    String(fps),
    "-i",
    "pipe:0",
    // Encode
    "-c:v",
    "libx264",
    "-crf",
    String(crf),
    "-preset",
    preset,
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    // Exact frame count guard
    "-frames:v",
    String(durationInFrames),
    output,
  ];
}

/** Spawns ffmpeg and streams PNG frames into stdin with backpressure. */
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
    child.on("error", (err) =>
      fail(new BrowserRenderError(`Could not start ffmpeg (${ffmpegPath}): ${err.message}`)),
    );
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolve();
      else
        reject(
          new BrowserRenderError(
            `ffmpeg exited with code ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
    child.stdin.on("error", () => {
      // EPIPE: ffmpeg exited early; close handler reports why.
    });
    signal?.addEventListener("abort", () => fail(new BrowserRenderError("Render canceled.")), {
      once: true,
    });

    const write = (chunk: Buffer): Promise<void> =>
      new Promise<void>((ok) => {
        if (child.stdin.write(chunk)) ok();
        else child.stdin.once("drain", ok);
      });

    produce(write)
      .then(() => child.stdin.end())
      .catch(fail);
  });
}

/**
 * Launches an isolated Chromium page, advances scene time frame-by-frame,
 * and streams PNG screenshots to FFmpeg.
 *
 * The scene HTML communicates scene time via two contracts:
 *   - `window.__IMAGINEER_FRAME__`   (integer frame index)
 *   - `window.__IMAGINEER_SECONDS__` (float seconds)
 *   - `document` CustomEvent `"imagineer:frame"` with `{ detail: { frame, seconds } }`
 *
 * Scenes should be fully self-contained (no external network requests).
 */
export async function renderBrowserScene(
  options: BrowserRenderOptions,
): Promise<BrowserRenderResult> {
  const started = performance.now();
  const scene = assertBrowserScene(options.scene);
  const { width, height, fps } = scene;
  const totalFrames = Math.min(scene.durationInFrames, options.maxFrames ?? scene.durationInFrames);

  const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const chromiumPath =
    options.chromiumPath ??
    process.env.CHROMIUM_PATH ??
    "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";

  const ffmpegArgs = buildFfmpegArgs({
    width,
    height,
    fps,
    durationInFrames: totalFrames,
    output: options.output,
    crf: options.crf,
    preset: options.preset,
  });

  let browser: Browser | null = null;
  let page: Page | null = null;

  try {
    browser = await chromium.launch({
      executablePath: chromiumPath,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        // Block all external network requests in the render sandbox
        "--disable-web-security",
        "--disable-background-networking",
      ],
      headless: true,
    });

    const context = await browser.newContext({
      viewport: { width, height },
      // Block external requests to enforce self-contained scene rule
      serviceWorkers: "block",
    });

    // Block outbound network except data: and blob: URIs
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:")) {
        return route.continue();
      }
      // Allow inline resources loaded from the page itself
      if (route.request().resourceType() === "document") {
        return route.continue();
      }
      return route.abort("blockedbyclient");
    });

    page = await context.newPage();

    // Load the scene HTML
    await page.setContent(scene.html, { waitUntil: "domcontentloaded" });

    // Render frames
    await encode(
      ffmpegPath,
      ffmpegArgs,
      async (write) => {
        for (let frame = 0; frame < totalFrames; frame++) {
          if (options.signal?.aborted) {
            throw new BrowserRenderError("Render canceled.");
          }

          // Advance scene time deterministically
          await page!.evaluate(
            ({ f, s }: { f: number; s: number }) => {
              (window as unknown as Record<string, unknown>).__IMAGINEER_FRAME__ = f;
              (window as unknown as Record<string, unknown>).__IMAGINEER_SECONDS__ = s;
              document.dispatchEvent(
                new CustomEvent("imagineer:frame", { detail: { frame: f, seconds: s } }),
              );
            },
            { f: frame, s: frame / fps },
          );

          // Playwright forces compositing before returning the buffer
          const png = await page!.screenshot({ type: "png" });
          await write(png);

          options.onProgress?.({
            frame: frame + 1,
            totalFrames,
            progress: (frame + 1) / totalFrames,
          });
        }
      },
      options.signal,
    );

    return {
      output: options.output,
      frames: totalFrames,
      durationSeconds: totalFrames / fps,
      renderMs: Math.round(performance.now() - started),
    };
  } finally {
    await page?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
