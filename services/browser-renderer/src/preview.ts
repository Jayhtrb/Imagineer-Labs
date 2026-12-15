import { spawn } from "node:child_process";
import { assertBrowserScene } from "@imagineer/scene-core";
import type { Browser } from "playwright";
import {
  BrowserRenderError,
  awaitSceneReady,
  launchIsolatedBrowser,
  openScenePage,
  type OpenedScenePage,
  type SceneReadiness,
} from "./render";

/**
 * Interactive Browser Studio preview capture.
 *
 * A `studio_preview` job does not encode a video. It loads a self-contained
 * HTML Studio document in the same isolated, network-blocked Chromium sandbox
 * used for video renders, seeks deterministically to ~35% of the scene
 * duration, screenshots one PNG frame, and returns diagnostics the AI agent
 * can inspect and repair. Page/runtime errors are reported, not thrown, so a
 * broken scene still yields a screenshot + diagnostics for the repair loop.
 */

/** Fraction of the scene duration at which the preview frame is taken. */
export const PREVIEW_FRAME_RATIO = 0.35;

/** Luminance standard deviation (0–255) at or above which a frame is non-blank. */
export const BLANK_LUMA_STDDEV_THRESHOLD = 4;

/** Default cap for `document.body.innerText` in the diagnostics payload. */
export const MAX_PREVIEW_DOM_TEXT = 4000;

/** Sampling size used by the blank-frame analysis (64x36 RGB = 6912 bytes). */
export const PREVIEW_ANALYSIS_SIZE = { width: 64, height: 36 } as const;

/** Maximum number of per-canvas size records included in diagnostics. */
const MAX_CANVAS_RECORDS = 32;

/** Maximum page/console error messages retained in diagnostics. */
const MAX_PAGE_ERROR_RECORDS = 50;

/** Maximum characters retained per page/console error message. */
const MAX_PAGE_ERROR_CHARS = 1000;

/** Maximum characters retained for the runtime error string. */
const MAX_RUNTIME_ERROR_CHARS = 2000;

const MAX_DOM_TEXT_LIMIT = 100_000;

const CANCELED_MESSAGE = "Preview canceled.";

export interface LumaAnalysis {
  /** Mean Rec. 709 luminance of the sampled RGB frame (0–255). */
  meanLuma: number;
  /** Population standard deviation of luminance (0–255). */
  lumaStdDev: number;
  /** True when `lumaStdDev >= BLANK_LUMA_STDDEV_THRESHOLD`. */
  nonBlank: boolean;
  /** Number of RGB pixels analysed. */
  pixelCount: number;
}

/**
 * Deterministic preview frame for a scene: the frame nearest to ~35% of the
 * duration, clamped to the last frame. A one-frame scene previews frame 0.
 */
export function previewFrameFor(
  durationInFrames: number,
  ratio: number = PREVIEW_FRAME_RATIO,
): number {
  if (!Number.isInteger(durationInFrames) || durationInFrames < 1) {
    throw new Error(
      `previewFrameFor requires a positive integer durationInFrames, got ${String(durationInFrames)}.`,
    );
  }
  const safeRatio = Number.isFinite(ratio)
    ? Math.min(1, Math.max(0, ratio))
    : PREVIEW_FRAME_RATIO;
  return Math.min(durationInFrames - 1, Math.round(durationInFrames * safeRatio));
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Pure luminance analysis over an RGB24 byte buffer (e.g. ffmpeg rawvideo
 * output). Blank detection is the standard deviation of Rec. 709 luma:
 * a flat frame (black, white, or any single colour) has stdDev 0, while a
 * frame with a drawn shape or text has a visibly larger spread. The default
 * threshold of 4 luma levels is deliberately conservative — a solid-colour
 * frame with no content reads as blank.
 */
export function analyzeRgbFrame(rgb: Uint8Array): LumaAnalysis {
  if (!(rgb instanceof Uint8Array)) {
    throw new Error("analyzeRgbFrame requires RGB24 bytes as a Uint8Array.");
  }
  if (rgb.length === 0 || rgb.length % 3 !== 0) {
    throw new Error(
      `analyzeRgbFrame requires non-empty RGB24 bytes (a multiple of 3), got ${rgb.length} bytes.`,
    );
  }
  const pixelCount = rgb.length / 3;
  let sum = 0;
  let sumSquares = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    const luma = 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2];
    sum += luma;
    sumSquares += luma * luma;
  }
  const mean = sum / pixelCount;
  // Population variance; guard tiny negative values from floating point error.
  const variance = Math.max(0, sumSquares / pixelCount - mean * mean);
  const stdDev = Math.sqrt(variance);
  return {
    meanLuma: roundTo(mean, 2),
    lumaStdDev: roundTo(stdDev, 2),
    nonBlank: stdDev >= BLANK_LUMA_STDDEV_THRESHOLD,
    pixelCount,
  };
}

/**
 * Decodes a PNG with ffmpeg to a tiny 64x36 raw RGB frame and analyses it for
 * blankness. Rejects when ffmpeg cannot be started, exits non-zero, or returns
 * an unexpected byte count; the caller turns that into `analysisError`.
 */
export function analyzePngWithFfmpeg(
  png: Buffer,
  ffmpegPath: string = process.env.FFMPEG_PATH ?? "ffmpeg",
  signal?: AbortSignal,
): Promise<LumaAnalysis> {
  const expectedBytes =
    PREVIEW_ANALYSIS_SIZE.width * PREVIEW_ANALYSIS_SIZE.height * 3;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new BrowserRenderError(CANCELED_MESSAGE));
      return;
    }
    const child = spawn(
      ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-vf",
        `scale=${PREVIEW_ANALYSIS_SIZE.width}:${PREVIEW_ANALYSIS_SIZE.height},format=rgb24`,
        "-f",
        "rawvideo",
        "pipe:1",
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    let total = 0;
    let stderr = "";
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill("SIGKILL");
      reject(error);
    };
    const onAbort = () => fail(new BrowserRenderError(CANCELED_MESSAGE));

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      // A 64x36 RGB frame is 6912 bytes; anything far beyond that means the
      // scale filter was not applied and the payload is not what we expect.
      if (total > expectedBytes * 4) {
        fail(
          new Error(
            `ffmpeg frame analysis returned more than ${expectedBytes * 4} bytes; expected ${expectedBytes}.`,
          ),
        );
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on("error", (error) =>
      fail(
        new Error(`Could not start ffmpeg (${ffmpegPath}): ${error.message}`),
      ),
    );
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code !== 0) {
        reject(
          new Error(
            `ffmpeg frame analysis exited with code ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`,
          ),
        );
        return;
      }
      const rgb = Buffer.concat(chunks);
      if (rgb.length !== expectedBytes) {
        reject(
          new Error(
            `ffmpeg frame analysis returned ${rgb.length} bytes; expected ${expectedBytes}.`,
          ),
        );
        return;
      }
      try {
        resolve(analyzeRgbFrame(rgb));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.stdin.on("error", () => {
      // EPIPE: ffmpeg exited early; the close handler reports why.
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdin.end(png);
  });
}

export interface CanvasSizeInfo {
  /** Backing-store width (`canvas.width`). */
  width: number;
  /** Backing-store height (`canvas.height`). */
  height: number;
  /** CSS layout width in whole pixels (`canvas.clientWidth`). */
  clientWidth: number;
  /** CSS layout height in whole pixels (`canvas.clientHeight`). */
  clientHeight: number;
  /** True when the backing store and the CSS box are both non-zero. */
  sized: boolean;
}

export interface StudioPreviewDiagnostics {
  /** No page/console errors, no runtime error, and a non-blank screenshot. */
  ok: boolean;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** Frame index the preview was taken at (~35% of the duration). */
  previewFrame: number;
  /** PNG byte length. */
  bytes: number;
  /** True only when ffmpeg analysis succeeded and found a non-blank frame. */
  nonBlank: boolean;
  /** Mean luminance (0–255) of the 64x36 sample; null when analysis failed. */
  meanLuma: number | null;
  /** Luminance standard deviation (0–255); null when analysis failed. */
  lumaStdDev: number | null;
  /**
   * Deduplicated page errors + console errors, in first-seen order. Capped at
   * 50 records of at most 1000 characters each; `pageErrorsTruncated` reports
   * when more distinct errors were observed.
   */
  pageErrors: string[];
  /** Additive: true when the 50-record page-error cap dropped messages. */
  pageErrorsTruncated: boolean;
  /**
   * `window.__IMAGINEER_ERROR__`, a readiness timeout message, or null.
   * Capped at 2000 characters.
   */
  runtimeError: string | null;
  /** `document.body.innerText` truncated to ~4000 characters. */
  domText: string;
  /** `document.querySelectorAll("*").length`. */
  elementCount: number;
  /** Number of DOM `<canvas>` elements. */
  canvasCount: number;
  /** Additive: per-canvas sizes, capped at 32 records. */
  canvases: CanvasSizeInfo[];
  /** Additive: canvases whose backing store or CSS box has a zero dimension. */
  zeroSizedCanvasCount: number;
  /** Additive: why blank-frame analysis could not run, else null. */
  analysisError: string | null;
}

export interface StudioPreviewResult {
  /** Screenshot of the scene viewport at the preview frame, PNG-encoded. */
  png: Buffer;
  diagnostics: StudioPreviewDiagnostics;
}

export interface StudioPreviewOptions {
  /** Untrusted scene; validated with assertBrowserScene before rendering. */
  scene: unknown;
  ffmpegPath?: string;
  chromiumPath?: string;
  signal?: AbortSignal;
  /** How long to wait for the readiness handshake. Default 20s. */
  readyTimeoutMs?: number;
  /** Force --single-process Chromium (macOS agent sandbox fallback). */
  singleProcess?: boolean;
  /** Override preview position (0–1). Default PREVIEW_FRAME_RATIO (0.35). */
  previewRatio?: number;
  /** Cap for domText. Default MAX_PREVIEW_DOM_TEXT (4000). */
  maxDomTextChars?: number;
  /** Settle wait after seeking, before the screenshot. Default 150ms. */
  settleMs?: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new BrowserRenderError(CANCELED_MESSAGE);
}

/** Rejects with a cancel error as soon as the signal aborts. */
function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new BrowserRenderError(CANCELED_MESSAGE));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new BrowserRenderError(CANCELED_MESSAGE));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readRuntimeError(page: OpenedScenePage["page"]): Promise<string | null> {
  return page.evaluate(() => {
    const value = (window as unknown as Record<string, unknown>).__IMAGINEER_ERROR__;
    return typeof value === "string" && value.trim() ? value : null;
  });
}

interface DomSnapshot {
  domText: string;
  elementCount: number;
  canvasCount: number;
  canvases: CanvasSizeInfo[];
  zeroSizedCanvasCount: number;
}

async function collectDomSnapshot(
  page: OpenedScenePage["page"],
  maxDomTextChars: number,
): Promise<DomSnapshot> {
  return page.evaluate(
    ({ maxChars, maxCanvases }: { maxChars: number; maxCanvases: number }) => {
      const canvasElements = Array.from(document.querySelectorAll("canvas"));
      // Keep this callback free of named local functions: tsx/esbuild's
      // keepNames transform would inject a `__name` helper that does not exist
      // inside the browser page.
      const canvases: CanvasSizeInfo[] = [];
      let zeroSizedCanvasCount = 0;
      for (const canvas of canvasElements) {
        const sized =
          canvas.width > 0 &&
          canvas.height > 0 &&
          canvas.clientWidth > 0 &&
          canvas.clientHeight > 0;
        if (!sized) zeroSizedCanvasCount += 1;
        if (canvases.length < maxCanvases) {
          canvases.push({
            width: canvas.width,
            height: canvas.height,
            clientWidth: canvas.clientWidth,
            clientHeight: canvas.clientHeight,
            sized,
          });
        }
      }
      return {
        domText: (document.body?.innerText ?? "").slice(0, maxChars),
        elementCount: document.querySelectorAll("*").length,
        canvasCount: canvasElements.length,
        canvases,
        zeroSizedCanvasCount,
      };
    },
    { maxChars: maxDomTextChars, maxCanvases: MAX_CANVAS_RECORDS },
  );
}

/**
 * Captures one Studio preview frame plus diagnostics.
 *
 * Contract with the Studio document:
 *   - It may define `window.__IMAGINEER_READY__ = false` and later set it to
 *     `true`; it may set `window.__IMAGINEER_ERROR__` on failure. A page that
 *     never defines `__IMAGINEER_READY__` is captured immediately.
 *   - On `document` CustomEvent `"imagineer:frame"` with `{ detail: { frame,
 *     seconds } }` (and the matching `window.__IMAGINEER_FRAME__` /
 *     `window.__IMAGINEER_SECONDS__` globals) it should render that frame.
 *   - The document is self-contained: external network requests are blocked.
 *
 * Only hard failures (invalid scene, Chromium launch/navigation failure,
 * abort) reject. Page/runtime errors are returned in diagnostics.
 */
export async function captureStudioPreview(
  options: StudioPreviewOptions,
): Promise<StudioPreviewResult> {
  const scene = assertBrowserScene(options.scene);
  const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const chromiumPath =
    options.chromiumPath ??
    process.env.CHROMIUM_PATH ??
    "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
  const readyTimeoutMs = options.readyTimeoutMs ?? 20_000;
  const previewFrame = previewFrameFor(scene.durationInFrames, options.previewRatio);
  const previewSeconds = previewFrame / scene.fps;
  const maxDomTextChars = Math.min(
    MAX_DOM_TEXT_LIMIT,
    Math.max(0, Math.floor(options.maxDomTextChars ?? MAX_PREVIEW_DOM_TEXT)),
  );
  const settleMs = Math.max(0, options.settleMs ?? 150);

  let browser: Browser | null = null;
  let opened: OpenedScenePage | null = null;

  try {
    throwIfAborted(options.signal);

    const launchPromise = launchIsolatedBrowser({
      chromiumPath,
      singleProcess:
        options.singleProcess ?? process.env.BROWSER_RENDER_SINGLE_PROCESS === "1",
    });
    // If the job is canceled while Chromium is still starting, close the
    // browser as soon as it arrives instead of leaking it.
    launchPromise
      .then((b) => {
        if (options.signal?.aborted) void b.close().catch(() => {});
      })
      .catch(() => {});
    browser = await withAbort(launchPromise, options.signal);

    throwIfAborted(options.signal);
    opened = await withAbort(
      openScenePage(browser, {
        html: scene.html,
        width: scene.width,
        height: scene.height,
      }),
      options.signal,
    );
    const { page, pageErrors } = opened;

    // Readiness handshake, soft: a scene that never becomes ready is still
    // captured so the AI can inspect the frame + error and repair it.
    let readiness: SceneReadiness;
    try {
      readiness = await withAbort(
        awaitSceneReady(page, { readyTimeoutMs, strict: false }),
        options.signal,
      );
    } catch (error) {
      throwIfAborted(options.signal);
      throw error;
    }

    throwIfAborted(options.signal);

    // Deterministic preview seek: the same event/global contract used by
    // renderBrowserScene for frame N.
    await withAbort(
      page.evaluate(
        ({ frame, seconds }: { frame: number; seconds: number }) => {
          const w = window as unknown as Record<string, unknown>;
          w.__IMAGINEER_FRAME__ = frame;
          w.__IMAGINEER_SECONDS__ = seconds;
          document.dispatchEvent(
            new CustomEvent("imagineer:frame", { detail: { frame, seconds } }),
          );
        },
        { frame: previewFrame, seconds: previewSeconds },
      ),
      options.signal,
    );

    // Wait briefly for the browser to paint the sought frame: two animation
    // frames (the second fires after the first paint) plus a short settle
    // window for deferred canvas / WebGL draws. rAF is best-effort: a page in
    // a non-painting state falls through to the settle wait.
    try {
      await withAbort(
        page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }),
        ),
        options.signal,
      );
    } catch {
      throwIfAborted(options.signal);
    }
    if (settleMs > 0) {
      await withAbort(delay(settleMs), options.signal);
    }

    const [runtimeErrorNow, dom] = await Promise.all([
      readRuntimeError(page),
      collectDomSnapshot(page, maxDomTextChars),
    ]);

    throwIfAborted(options.signal);
    const png = await withAbort(page.screenshot({ type: "png" }), options.signal);

    let analysis: LumaAnalysis | null = null;
    let analysisError: string | null = null;
    try {
      analysis = await withAbort(
        analyzePngWithFfmpeg(png, ffmpegPath, options.signal),
        options.signal,
      );
    } catch (error) {
      throwIfAborted(options.signal);
      analysisError = error instanceof Error ? error.message : String(error);
    }

    // A scene that never reached ready is a runtime failure too: surface it
    // so `ok` is false and the agent sees why the frame may be stale.
    let runtimeError = runtimeErrorNow ?? readiness.runtimeError;
    if (!runtimeError && readiness.timedOut) {
      runtimeError = `Scene did not become ready within ${readyTimeoutMs}ms.`;
    }

    // Deduplicate and bound the error payloads: diagnostics are stored in a
    // JSON column and consumed by the AI repair loop, so a scene that throws
    // in a loop must not be able to bloat the job row.
    const uniquePageErrors = [...new Set(pageErrors)];
    const pageErrorList = uniquePageErrors
      .slice(0, MAX_PAGE_ERROR_RECORDS)
      .map((message) =>
        message.length > MAX_PAGE_ERROR_CHARS
          ? `${message.slice(0, MAX_PAGE_ERROR_CHARS - 1)}…`
          : message,
      );
    const nonBlank = analysis?.nonBlank === true;
    const ok = uniquePageErrors.length === 0 && !runtimeError && nonBlank;

    const diagnostics: StudioPreviewDiagnostics = {
      ok,
      width: scene.width,
      height: scene.height,
      fps: scene.fps,
      durationInFrames: scene.durationInFrames,
      previewFrame,
      bytes: png.length,
      nonBlank,
      meanLuma: analysis?.meanLuma ?? null,
      lumaStdDev: analysis?.lumaStdDev ?? null,
      pageErrors: pageErrorList,
      pageErrorsTruncated: uniquePageErrors.length > MAX_PAGE_ERROR_RECORDS,
      runtimeError: runtimeError ? runtimeError.slice(0, MAX_RUNTIME_ERROR_CHARS) : null,
      domText: dom.domText,
      elementCount: dom.elementCount,
      canvasCount: dom.canvasCount,
      canvases: dom.canvases,
      zeroSizedCanvasCount: dom.zeroSizedCanvasCount,
      analysisError,
    };

    return { png, diagnostics };
  } finally {
    await opened?.page.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
