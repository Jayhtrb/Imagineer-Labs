import { spawn } from "node:child_process";
import { assertBrowserScene } from "@imagineer/scene-core";
import type { Browser } from "playwright";
import {
  BLANK_LUMA_STDDEV_THRESHOLD,
  MAX_PREVIEW_DOM_TEXT,
  PREVIEW_ANALYSIS_SIZE,
  analyzeRgbFrame,
  type LumaAnalysis,
} from "./preview";
import {
  BrowserRenderError,
  awaitSceneReady,
  launchIsolatedBrowser,
  openScenePage,
  type OpenedScenePage,
  type SceneReadiness,
} from "./render";

/**
 * Wave 1.3 multi-frame, scene-aware Studio inspection.
 *
 * A `studio_inspect` job loads a self-contained HTML Studio document in the
 * same isolated, network-blocked Chromium sandbox used for video renders,
 * samples a handful of milestone frames (opening, early, midpoint, late,
 * closing), screenshots each one, and returns the PNGs plus diagnostics used
 * by the AI agent and QA. Scene-level defects (blank frames, page/runtime
 * errors, clipped text, unreadable typography, frozen animation) are reported
 * as `defects` with `ok:false` rather than thrown, so a broken scene still
 * yields screenshots + diagnostics for the repair loop.
 *
 * Only hard failures reject: invalid scene, Chromium launch/navigation
 * failure, or cancellation (AbortSignal).
 */

/** Default milestone ratios: opening, early, midpoint, late, closing. */
export const DEFAULT_INSPECTION_RATIOS = [0.04, 0.18, 0.35, 0.62, 0.9] as const;

/** Ratio used to pick the primary (middle) frame for `storage_path`. */
export const PRIMARY_INSPECTION_RATIO = 0.35;

/** Mean absolute RGB difference (0–255 scale) at/above which motion counts as progressed. */
export const MOTION_DIFF_THRESHOLD = 0.8;
/**
 * A pair also counts as progressed when at least this fraction of 64x36 cells
 * changed by >= MOTION_CHANGED_PIXEL_DELTA. Whole-frame mean absolute RGB is
 * dominated by the background and misses small but clearly moving elements
 * (e.g. an infographic counter/curve on a flat backdrop).
 */
export const MOTION_CHANGED_RATIO_THRESHOLD = 0.002;
/** Per-cell (3-channel max) RGB delta that counts as a changed cell. */
export const MOTION_CHANGED_PIXEL_DELTA = 12;

/** Consecutive-frame RGB difference at/below which two samples are considered identical. */
export const IDENTICAL_PAIR_DIFF_THRESHOLD = 0.01;

/**
 * Text smaller than this (computed px) is flagged as `tiny_text`; below
 * TINY_TEXT_ERROR_MAX_PX it is an error, from 8px up to (not including) 10px a
 * warning. The thresholds assume the 1920x1080 Studio design canvas.
 */
export const TINY_TEXT_WARNING_MAX_PX = 10;
export const TINY_TEXT_ERROR_MAX_PX = 8;

/** Horizontal/vertical scroll overflow tolerance in CSS pixels. */
export const TEXT_OVERFLOW_TOLERANCE_PX = 2;

/** How far a text element may extend beyond the viewport before it is offscreen. */
export const TEXT_OFFSCREEN_TOLERANCE_PX = 2;

/**
 * Optional warning: a non-blank frame whose luma stdDev is below this reads as
 * very low contrast. Blank detection still uses preview's 4-level threshold.
 */
export const LOW_CONTRAST_LUMA_STDDEV_THRESHOLD = 10;

/** Maximum text-issue records retained per category per frame. */
export const MAX_TEXT_ISSUE_RECORDS = 40;

/** Maximum characters of an element's text retained in a text-issue record. */
export const MAX_TEXT_RECORD_CHARS = 160;

/** Maximum page/console error messages retained in the diagnostics payload. */
const MAX_PAGE_ERROR_RECORDS = 50;
const MAX_PAGE_ERROR_CHARS = 1000;
const MAX_RUNTIME_ERROR_RECORDS = 20;
const MAX_RUNTIME_ERROR_CHARS = 2000;
const MAX_DOM_TEXT_LIMIT = 100_000;
const MAX_TEXT_SUMMARY_ISSUES = 20;
const DEFAULT_READY_TIMEOUT_MS = 20_000;
const DEFAULT_SETTLE_MS = 150;

const CANCELED_MESSAGE = "Inspection canceled.";

export interface InspectionFramePlanEntry {
  /** Milestone ratio (0–1) this sample represents. */
  ratio: number;
  /** Scene frame index to seek to. */
  frame: number;
  /** Scene time in seconds (`frame / fps`). */
  seconds: number;
}

export interface TextRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/** A text element that triggered at least one typography/layout flag. */
export interface TextIssueRecord {
  /** Lowercase element tag name. */
  tag: string;
  /** Element text, capped at MAX_TEXT_RECORD_CHARS. */
  text: string;
  /** Viewport-relative bounding rect in CSS pixels. */
  rect: TextRect;
  /** Computed font-size in CSS pixels. */
  fontSize: number;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  /**
   * Flags that applied to this element: "overflow-x", "overflow-y",
   * "offscreen", "tiny", "tiny-error" (< 8px) or "tiny-warning" (8–10px).
   */
  reasons: string[];
}

export interface TextMetrics {
  /** Number of visible elements that directly contain non-whitespace text. */
  checked: number;
  /** Overflowing elements, capped at MAX_TEXT_ISSUE_RECORDS. */
  overflow: TextIssueRecord[];
  /** Elements with visible text outside the viewport, capped. */
  offscreen: TextIssueRecord[];
  /** Elements with computed font-size < 10px, capped. */
  tiny: TextIssueRecord[];
  /** Total overflowing elements observed (may exceed `overflow.length`). */
  overflowCount: number;
  offscreenCount: number;
  tinyCount: number;
  /** Tiny-text elements below 8px (error severity). */
  tinyErrorCount: number;
  /** Tiny-text elements from 8px up to (not including) 10px (warning severity). */
  tinyWarningCount: number;
  /** Largest computed font-size among checked text elements (0 when none). */
  maxFontSize: number;
  /** Smallest computed font-size among checked text elements (0 when none). */
  minFontSize: number;
  /** True when any record list hit the per-category cap. */
  recordsTruncated: boolean;
}

export interface StudioInspectionFrame {
  /** Sample index (0-based, in sampling order). */
  index: number;
  /** Milestone ratio used to derive `frame`. */
  ratio: number;
  /** Scene frame index sampled. */
  frame: number;
  /** Scene seconds at `frame`. */
  seconds: number;
  /** PNG byte length. */
  pngBytes: number;
  /** Mean Rec. 709 luma (0–255), or null when analysis failed. */
  meanLuma: number | null;
  /** Population luma stdDev (0–255), or null when analysis failed. */
  lumaStdDev: number | null;
  /** Additive: fraction of 64x36 cells whose max-channel delta >= 12 vs previous frame. */
  changedRatioFromPrevious?: number | null;
  /** Additive: largest per-cell max-channel RGB delta vs previous frame (0–255). */
  maxCellDeltaFromPrevious?: number | null;
  /** True only when ffmpeg analysis succeeded and luma stdDev >= 4. */
  nonBlank: boolean;
  /** `document.body.innerText`, truncated to `maxDomTextChars`. */
  domText: string;
  elementCount: number;
  canvasCount: number;
  /** Additive: canvases with a non-zero backing store and CSS box. */
  sizedCanvasCount: number;
  textMetrics: TextMetrics;
  /**
   * Page/console errors first observed while sampling this frame (a snapshot
   * delta, so an error that fires once is attached to exactly one frame).
   */
  pageErrors: string[];
  /** `window.__IMAGINEER_ERROR__` or a readiness failure/timeout, else null. */
  runtimeError: string | null;
  /**
   * Mean absolute RGB channel difference (0–255 scale) between this 64x36
   * sample and the previous sampled frame; null for the first frame or when
   * either frame could not be analysed.
   */
  diffFromPrevious: number | null;
  /** Per-frame health (does not include aggregate motion checks). */
  ok: boolean;
  /** Additive: ffmpeg analysis failure for this frame, else null. */
  analysisError: string | null;
  /** Additive: relative storage path, attached by the worker after upload. */
  storagePath?: string;
}

export interface StudioInspectionMotion {
  /** True when at least one consecutive pair diff >= MOTION_DIFF_THRESHOLD (single-frame: true). */
  progressed: boolean;
  /** Largest consecutive-pair diff (0–255), 0 when no pairs could be compared. */
  maxDiff: number;
  /** Smallest consecutive-pair diff (0–255), 0 when no pairs could be compared. */
  minDiff: number;
  /** Consecutive pairs whose diff <= IDENTICAL_PAIR_DIFF_THRESHOLD. */
  identicalPairs: number;
  /** Consecutive-pair diffs in sampling order (0–255). */
  pairDiffs: number[];
  /** Additive: true when at least one consecutive pair could be compared. */
  applicable: boolean;
  /** Additive: progression threshold (0–255) applied to pairDiffs. */
  threshold: number;
  /** Additive: fraction-of-cells progression threshold applied to changedRatios. */
  changedRatioThreshold?: number;
  /** Additive: per-pair changed-cell fractions in sampling order. */
  changedRatios?: number[];
  /** Additive: largest changed-cell fraction. */
  maxChangedRatio?: number;
}

export interface StudioInspectionTextSummary {
  /** Sum of per-frame overflow counts. */
  overflowCount: number;
  /** Sum of per-frame offscreen counts. */
  offscreenCount: number;
  /** Sum of per-frame tiny-text (< 10px) counts. */
  tinyCount: number;
  /** Additive: sum of per-frame tiny-text (< 8px) error counts. */
  tinyErrorCount: number;
  /** Additive: sum of per-frame tiny-text (8–10px) warning counts. */
  tinyWarningCount: number;
  /** Additive: off-screen counts that only occur at opening/early frames and clear by midpoint. */
  transientOffscreenCount?: number;
  /** Human-readable text defect messages (capped). */
  issues: string[];
}

export type StudioInspectionDefectCode =
  | "blank_frame"
  | "runtime_error"
  | "page_error"
  | "text_overflow"
  | "text_offscreen"
  | "tiny_text"
  | "static_animation"
  | "frozen_animation"
  | "no_visual_content"
  | "missing_text"
  | "low_contrast"
  | "inspection_failed";

export interface StudioInspectionDefect {
  code: StudioInspectionDefectCode;
  severity: "error" | "warning";
  /**
   * Scene frame index (matches `StudioInspectionFrame.frame`; use
   * `detail.sampleIndex` for the sampling-order index) when frame-specific.
   */
  frame?: number;
  /** Milestone ratio of the affected frame when frame-specific. */
  ratio?: number;
  message: string;
  detail?: Record<string, unknown>;
}

export interface StudioInspectionDiagnostics {
  kind: "studio_inspect";
  /** True only when there are no error-severity defects. */
  ok: boolean;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  frames: StudioInspectionFrame[];
  motion: StudioInspectionMotion;
  text: StudioInspectionTextSummary;
  defects: StudioInspectionDefect[];
  /** Deduplicated page/console errors across frames (capped 50 x 1000 chars). */
  pageErrors: string[];
  /** Deduplicated runtime/readiness errors across frames (capped 20 x 2000 chars). */
  runtimeErrors: string[];
  summary: string;
  /** Additive: true when the page-error / runtime-error caps dropped entries. */
  pageErrorsTruncated: boolean;
  runtimeErrorsTruncated: boolean;
}

export interface StudioInspectionResult {
  /** One PNG per `diagnostics.frames` entry, in the same order. */
  pngs: Buffer[];
  diagnostics: StudioInspectionDiagnostics;
}

export interface StudioInspectionOptions {
  /** Untrusted scene; validated with assertBrowserScene before rendering. */
  scene: unknown;
  ffmpegPath?: string;
  chromiumPath?: string;
  signal?: AbortSignal;
  /** How long to wait for the readiness handshake. Default 20s. */
  readyTimeoutMs?: number;
  /** Force --single-process Chromium (macOS agent sandbox fallback). */
  singleProcess?: boolean;
  /** Milestone ratios in sampling order (0–1). Default DEFAULT_INSPECTION_RATIOS. */
  ratios?: number[];
  /** Settle wait after seeking each frame, before the screenshot. Default 150ms. */
  settleMs?: number;
  /** Cap for each frame's domText. Default MAX_PREVIEW_DOM_TEXT (4000). */
  maxDomTextChars?: number;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Resolves milestone ratios to scene frames. Frames are clamped to
 * `[0, durationInFrames - 1]`, and duplicate target frames (tiny durations)
 * are collapsed, keeping the first ratio that mapped to the frame.
 */
export function inspectionFramePlan(
  durationInFrames: number,
  fps: number,
  ratios: readonly number[] = DEFAULT_INSPECTION_RATIOS,
): InspectionFramePlanEntry[] {
  if (!Number.isInteger(durationInFrames) || durationInFrames < 1) {
    throw new Error(
      `inspectionFramePlan requires a positive integer durationInFrames, got ${String(durationInFrames)}.`,
    );
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`inspectionFramePlan requires a positive fps, got ${String(fps)}.`);
  }
  const safeRatios = ratios
    .filter((ratio) => Number.isFinite(ratio))
    .map((ratio) => Math.min(1, Math.max(0, ratio)));
  const effectiveRatios = safeRatios.length > 0 ? safeRatios : DEFAULT_INSPECTION_RATIOS;
  const seenFrames: number[] = [];
  const plan: InspectionFramePlanEntry[] = [];
  for (const ratio of effectiveRatios) {
    const frame = Math.min(durationInFrames - 1, Math.round(durationInFrames * ratio));
    if (seenFrames.includes(frame)) continue;
    seenFrames.push(frame);
    plan.push({ ratio, frame, seconds: frame / fps });
  }
  return plan;
}

/**
 * Mean absolute RGB channel difference between two equal-sized RGB24 buffers,
 * on the 0–255 scale (0 = identical). Used for frozen/static animation
 * detection over ffmpeg's 64x36 analysis samples.
 */
export function meanAbsoluteRgbDiff(previous: Uint8Array, current: Uint8Array): number {
  if (!(previous instanceof Uint8Array) || !(current instanceof Uint8Array)) {
    throw new Error("meanAbsoluteRgbDiff requires two Uint8Array RGB24 buffers.");
  }
  if (previous.length === 0 || previous.length % 3 !== 0) {
    throw new Error(
      `meanAbsoluteRgbDiff requires non-empty RGB24 bytes, got ${previous.length} bytes.`,
    );
  }
  if (previous.length !== current.length) {
    throw new Error(
      `meanAbsoluteRgbDiff requires equal buffer lengths, got ${previous.length} and ${current.length}.`,
    );
  }
  let sum = 0;
  for (let i = 0; i < previous.length; i++) {
    sum += Math.abs(previous[i] - current[i]);
  }
  return roundTo(sum / previous.length, 3);
}

/**
 * Frame difference statistics between two equal-sized RGB24 buffers:
 * - meanAbs: whole-frame mean absolute channel difference (0–255)
 * - changedRatio: fraction of pixels with a max-channel delta >= 12
 * - maxCellDelta: largest per-pixel max-channel delta (0–255)
 */
export function frameDifferenceStats(
  previous: Uint8Array,
  current: Uint8Array,
): { meanAbs: number; changedRatio: number; maxCellDelta: number } {
  if (
    !(previous instanceof Uint8Array) ||
    !(current instanceof Uint8Array) ||
    previous.length === 0 ||
    previous.length % 3 !== 0 ||
    previous.length !== current.length
  ) {
    throw new Error("frameDifferenceStats requires equal-sized non-empty RGB24 buffers.");
  }
  let sum = 0;
  let changed = 0;
  let maxCellDelta = 0;
  const pixels = previous.length / 3;
  for (let index = 0; index < previous.length; index += 3) {
    const dr = Math.abs(previous[index]! - current[index]!);
    const dg = Math.abs(previous[index + 1]! - current[index + 1]!);
    const db = Math.abs(previous[index + 2]! - current[index + 2]!);
    const cell = Math.max(dr, dg, db);
    sum += dr + dg + db;
    if (cell > maxCellDelta) maxCellDelta = cell;
    if (cell >= MOTION_CHANGED_PIXEL_DELTA) changed += 1;
  }
  return {
    meanAbs: roundTo(sum / previous.length, 3),
    changedRatio: roundTo(changed / pixels, 4),
    maxCellDelta: Math.round(maxCellDelta),
  };
}

/**
 * Decodes a PNG with ffmpeg to the shared 64x36 raw RGB24 analysis frame.
 * Rejects when ffmpeg cannot start, exits non-zero, or returns the wrong byte
 * count; the caller turns that into an analysis error.
 */
function decodePngToRgbWithFfmpeg(
  png: Buffer,
  ffmpegPath: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const expectedBytes = PREVIEW_ANALYSIS_SIZE.width * PREVIEW_ANALYSIS_SIZE.height * 3;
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
      fail(new Error(`Could not start ffmpeg (${ffmpegPath}): ${error.message}`)),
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
      resolve(rgb);
    });
    child.stdin.on("error", () => {
      // EPIPE: ffmpeg exited early; the close handler reports why.
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdin.end(png);
  });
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

interface RawInspectionDomSnapshot {
  runtimeError: string | null;
  domText: string;
  elementCount: number;
  canvasCount: number;
  sizedCanvasCount: number;
  textMetrics: TextMetrics;
}

/**
 * Per-frame DOM/runtime diagnostics: visible text, element/canvas counts, and
 * typography layout checks (overflow, offscreen, tiny text).
 *
 * The browser callback deliberately contains no named local functions:
 * tsx/esbuild's keepNames transform would inject a `__name` helper that does
 * not exist inside the page.
 */
function collectInspectionDom(
  page: OpenedScenePage["page"],
  maxDomTextChars: number,
): Promise<RawInspectionDomSnapshot> {
  return page.evaluate(
    (args: {
      maxChars: number;
      maxRecords: number;
      maxRecordTextChars: number;
      tinyWarningPx: number;
      tinyErrorPx: number;
      overflowTolerancePx: number;
      offscreenTolerancePx: number;
    }) => {
      const w = window as unknown as Record<string, unknown>;
      const rawError = w.__IMAGINEER_ERROR__;
      const runtimeError =
        typeof rawError === "string" && rawError.trim() ? rawError : null;

      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const body = document.body;
      const allElements = body ? Array.from(body.querySelectorAll("*")) : [];
      const candidates: Element[] = [];
      if (body) candidates.push(body);
      for (const el of allElements) candidates.push(el);

      const overflow: TextIssueRecord[] = [];
      const offscreen: TextIssueRecord[] = [];
      const tiny: TextIssueRecord[] = [];
      let checked = 0;
      let overflowCount = 0;
      let offscreenCount = 0;
      let tinyCount = 0;
      let tinyErrorCount = 0;
      let tinyWarningCount = 0;
      let maxFontSize = 0;
      let minFontSize = 0;
      let recordsTruncated = false;

      for (const el of candidates) {
        const tag = el.tagName.toLowerCase();
        if (
          tag === "script" ||
          tag === "style" ||
          tag === "noscript" ||
          tag === "template" ||
          tag === "title" ||
          tag === "meta" ||
          tag === "link" ||
          tag === "head" ||
          tag === "br" ||
          tag === "source" ||
          tag === "track"
        ) {
          continue;
        }

        // Text elements: HTML elements that directly contain non-whitespace
        // text, plus SVG <text> (via its textContent; nested <tspan> is
        // covered by the parent <text> record).
        let text = "";
        if (
          el.namespaceURI === "http://www.w3.org/2000/svg" &&
          (tag === "text" || tag === "tspan")
        ) {
          if (tag === "tspan") continue;
          text = (el.textContent ?? "").trim();
        } else {
          let direct = "";
          for (const node of Array.from(el.childNodes)) {
            if (node.nodeType === 3) direct += node.nodeValue ?? "";
          }
          text = direct.trim();
        }
        if (!text) continue;

        const style = window.getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse" ||
          Number(style.opacity) === 0
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;

        const rawFontSize = Number.parseFloat(style.fontSize);
        const fontSizeKnown = Number.isFinite(rawFontSize);
        const fontSize = fontSizeKnown ? Math.round(rawFontSize * 100) / 100 : 0;
        checked += 1;
        if (fontSizeKnown) {
          if (fontSize > maxFontSize) maxFontSize = fontSize;
          if (minFontSize === 0 || fontSize < minFontSize) minFontSize = fontSize;
        }

        const htmlEl = el as HTMLElement;
        const clientWidth =
          typeof htmlEl.clientWidth === "number" ? htmlEl.clientWidth : 0;
        const clientHeight =
          typeof htmlEl.clientHeight === "number" ? htmlEl.clientHeight : 0;
        const scrollWidth =
          typeof htmlEl.scrollWidth === "number" ? htmlEl.scrollWidth : 0;
        const scrollHeight =
          typeof htmlEl.scrollHeight === "number" ? htmlEl.scrollHeight : 0;

        // Inline boxes have clientWidth/clientHeight 0 and no scrollable box;
        // SVG text has no client/scroll metrics. Only flag overflow on boxes
        // that actually have a client box to overflow.
        const canOverflow =
          style.display !== "inline" && (clientWidth > 0 || clientHeight > 0);
        // Only report scroll overflow when the computed style actually clips
        // that axis. A default `overflow: visible` heading can have a font
        // glyph box slightly taller than its line box (scrollHeight > clientHeight)
        // without clipping any ink; flagging that is a false positive.
        const clipsX = style.overflowX !== "visible";
        const clipsY = style.overflowY !== "visible";
        // Text ink bounds: a block element's own box can sit inside the
        // viewport while its nowrap text overflows visibly (and is then cut by
        // the viewport / a clipping ancestor). Measure the actual text range,
        // not only the element box.
        let textLeft = rect.left;
        let textTop = rect.top;
        let textRight = rect.right;
        let textBottom = rect.bottom;
        const isSvgText =
          el.namespaceURI === "http://www.w3.org/2000/svg";
        // Range.getClientRects on SVG text can return the whole SVG viewport
        // rather than the glyph run, so only use Range ink bounds for HTML.
        if (!isSvgText) {
          try {
            const range = document.createRange();
            range.selectNodeContents(el);
            const rects = Array.from(range.getClientRects()).filter(
              (candidate) => candidate.width > 0 && candidate.height > 0,
            );
            if (rects.length > 0) {
              textLeft = Math.min(...rects.map((candidate) => candidate.left));
              textTop = Math.min(...rects.map((candidate) => candidate.top));
              textRight = Math.max(...rects.map((candidate) => candidate.right));
              textBottom = Math.max(...rects.map((candidate) => candidate.bottom));
            }
          } catch {
            // Range measurement is best-effort; fall back to the element box.
          }
        }
        // Nearest clipping ancestors (skip html/body: viewport cut-off is
        // reported as `offscreen`). An element with overflow:visible inside an
        // overflow:hidden wrapper is still clipped by that wrapper.
        let clipLeft = -Infinity;
        let clipTop = -Infinity;
        let clipRight = Infinity;
        let clipBottom = Infinity;
        let hasClipAncestor = false;
        for (
          let ancestor = el.parentElement;
          ancestor && ancestor !== document.body && ancestor !== document.documentElement;
          ancestor = ancestor.parentElement
        ) {
          const ancestorStyle = window.getComputedStyle(ancestor);
          const ancestorX = ancestorStyle.overflowX;
          const ancestorY = ancestorStyle.overflowY;
          if (ancestorX !== "visible" || ancestorY !== "visible") {
            const ancestorRect = ancestor.getBoundingClientRect();
            hasClipAncestor = true;
            if (ancestorX !== "visible") {
              clipLeft = Math.max(clipLeft, ancestorRect.left);
              clipRight = Math.min(clipRight, ancestorRect.right);
            }
            if (ancestorY !== "visible") {
              clipTop = Math.max(clipTop, ancestorRect.top);
              clipBottom = Math.min(clipBottom, ancestorRect.bottom);
            }
          }
        }
        const clippedByAncestorX =
          hasClipAncestor &&
          (textLeft < clipLeft - args.overflowTolerancePx ||
            textRight > clipRight + args.overflowTolerancePx);
        const clippedByAncestorY =
          hasClipAncestor &&
          (textTop < clipTop - args.overflowTolerancePx ||
            textBottom > clipBottom + args.overflowTolerancePx);
        const overflowsX =
          (canOverflow &&
            clipsX &&
            scrollWidth > clientWidth + args.overflowTolerancePx) ||
          clippedByAncestorX;
        const overflowsY =
          (canOverflow &&
            clipsY &&
            scrollHeight > clientHeight + args.overflowTolerancePx) ||
          clippedByAncestorY;
        const isOverflow = overflowsX || overflowsY;
        // Effective (visible) ink bounds: ink clipped by the element's or an
        // ancestor's overflow box is reported as overflow, not as off-screen.
        // Only ink that survives clipping and still leaves the viewport is
        // off-screen.
        let effLeft = textLeft;
        let effTop = textTop;
        let effRight = textRight;
        let effBottom = textBottom;
        if (canOverflow && clipsX) {
          effLeft = Math.max(effLeft, rect.left);
          effRight = Math.min(effRight, rect.right);
        }
        if (canOverflow && clipsY) {
          effTop = Math.max(effTop, rect.top);
          effBottom = Math.min(effBottom, rect.bottom);
        }
        if (hasClipAncestor) {
          effLeft = Math.max(effLeft, clipLeft);
          effRight = Math.min(effRight, clipRight);
          effTop = Math.max(effTop, clipTop);
          effBottom = Math.min(effBottom, clipBottom);
        }
        const isOffscreen =
          effLeft < -args.offscreenTolerancePx ||
          effTop < -args.offscreenTolerancePx ||
          effRight > viewportWidth + args.offscreenTolerancePx ||
          effBottom > viewportHeight + args.offscreenTolerancePx;
        const isTiny = fontSizeKnown && fontSize < args.tinyWarningPx;
        const isTinyError = isTiny && fontSize < args.tinyErrorPx;

        if (isOverflow) overflowCount += 1;
        if (isOffscreen) offscreenCount += 1;
        if (isTiny) {
          tinyCount += 1;
          if (isTinyError) tinyErrorCount += 1;
          else tinyWarningCount += 1;
        }
        if (!isOverflow && !isOffscreen && !isTiny) continue;

        const reasons: string[] = [];
        if (overflowsX) reasons.push("overflow-x");
        if (overflowsY) reasons.push("overflow-y");
        if (isOffscreen) reasons.push("offscreen");
        if (isTiny) reasons.push("tiny");
        if (isTinyError) reasons.push("tiny-error");
        else if (isTiny) reasons.push("tiny-warning");

        const record: TextIssueRecord = {
          tag,
          text:
            text.length > args.maxRecordTextChars
              ? `${text.slice(0, args.maxRecordTextChars)}…`
              : text,
          rect: {
            left: Math.round(rect.left * 100) / 100,
            top: Math.round(rect.top * 100) / 100,
            right: Math.round(rect.right * 100) / 100,
            bottom: Math.round(rect.bottom * 100) / 100,
            width: Math.round(rect.width * 100) / 100,
            height: Math.round(rect.height * 100) / 100,
          },
          fontSize,
          scrollWidth,
          clientWidth,
          scrollHeight,
          clientHeight,
          reasons,
        };

        if (isOverflow) {
          if (overflow.length < args.maxRecords) overflow.push(record);
          else recordsTruncated = true;
        }
        if (isOffscreen) {
          if (offscreen.length < args.maxRecords) offscreen.push(record);
          else recordsTruncated = true;
        }
        if (isTiny) {
          if (tiny.length < args.maxRecords) tiny.push(record);
          else recordsTruncated = true;
        }
      }

      const canvasElements = Array.from(document.querySelectorAll("canvas"));
      let sizedCanvasCount = 0;
      for (const canvas of canvasElements) {
        if (
          canvas.width > 0 &&
          canvas.height > 0 &&
          canvas.clientWidth > 0 &&
          canvas.clientHeight > 0
        ) {
          sizedCanvasCount += 1;
        }
      }

      return {
        runtimeError,
        domText: (document.body?.innerText ?? "").slice(0, args.maxChars),
        elementCount: document.querySelectorAll("*").length,
        canvasCount: canvasElements.length,
        sizedCanvasCount,
        textMetrics: {
          checked,
          overflow,
          offscreen,
          tiny,
          overflowCount,
          offscreenCount,
          tinyCount,
          tinyErrorCount,
          tinyWarningCount,
          maxFontSize: Math.round(maxFontSize * 100) / 100,
          minFontSize: Math.round(minFontSize * 100) / 100,
          recordsTruncated,
        },
      };
    },
    {
      maxChars: maxDomTextChars,
      maxRecords: MAX_TEXT_ISSUE_RECORDS,
      maxRecordTextChars: MAX_TEXT_RECORD_CHARS,
      tinyWarningPx: TINY_TEXT_WARNING_MAX_PX,
      tinyErrorPx: TINY_TEXT_ERROR_MAX_PX,
      overflowTolerancePx: TEXT_OVERFLOW_TOLERANCE_PX,
      offscreenTolerancePx: TEXT_OFFSCREEN_TOLERANCE_PX,
    },
  );
}

/** Deduplicates and bounds an error-message list for the diagnostics JSON. */
function sanitizeErrorList(
  messages: string[],
  maxRecords: number,
  maxChars: number,
): { list: string[]; truncated: boolean } {
  const unique = [...new Set(messages)];
  const truncated = unique.length > maxRecords;
  const list = unique.slice(0, maxRecords).map((message) =>
    message.length > maxChars ? `${message.slice(0, maxChars - 1)}…` : message,
  );
  return { list, truncated };
}

function summarizeTextExample(record: TextIssueRecord | undefined): string {
  if (!record) return "";
  const snippet =
    record.text.length > 60 ? `${record.text.slice(0, 59)}…` : record.text;
  return `<${record.tag}> "${snippet}" (scroll ${record.scrollWidth}x${record.scrollHeight} vs client ${record.clientWidth}x${record.clientHeight}, font ${record.fontSize}px)`;
}

interface InspectionSummaryInput {
  frames: StudioInspectionFrame[];
  motion: StudioInspectionMotion;
  defects: StudioInspectionDefect[];
}

function buildInspectionSummary({
  frames,
  motion,
  defects,
}: InspectionSummaryInput): string {
  const errors = defects.filter((defect) => defect.severity === "error");
  const warnings = defects.filter((defect) => defect.severity === "warning");
  const ratios = frames
    .map((frame) => `${Math.round(frame.ratio * 100)}%`)
    .join("/");
  const motionText = motion.applicable
    ? motion.progressed
      ? `motion progressed (max mean diff ${motion.maxDiff}, max changed cells ${((motion.maxChangedRatio ?? 0) * 100).toFixed(2)}%)`
      : `motion did not progress (max mean diff ${motion.maxDiff}, max changed cells ${((motion.maxChangedRatio ?? 0) * 100).toFixed(2)}%)`
    : frames.length < 2
      ? "single-frame scene (motion progression not applicable)"
      : "motion not evaluated (frame image analysis unavailable)";
  const counts = new Map<string, number>();
  for (const defect of defects) {
    counts.set(defect.code, (counts.get(defect.code) ?? 0) + 1);
  }
  const codes = [...counts.entries()]
    .map(([code, count]) => (count > 1 ? `${code} x${count}` : code))
    .join(", ");
  if (errors.length === 0 && warnings.length === 0) {
    return `Studio inspection passed: ${frames.length} frame(s) at ${ratios}; all non-blank; ${motionText}; no text or runtime issues.`;
  }
  if (errors.length === 0) {
    return `Studio inspection passed with ${warnings.length} warning(s) across ${frames.length} frame(s) at ${ratios}: ${codes}; ${motionText}.`;
  }
  return `Studio inspection failed: ${errors.length} error(s)${
    warnings.length > 0 ? `, ${warnings.length} warning(s)` : ""
  } across ${frames.length} frame(s) at ${ratios}: ${codes}; ${motionText}.`;
}

/**
 * Captures milestone frames of a Studio scene plus multi-frame diagnostics.
 *
 * Contract with the Studio document (same as video renders / previews):
 *   - It may define `window.__IMAGINEER_READY__ = false` and later set it to
 *     `true`; it may set `window.__IMAGINEER_ERROR__` on failure. A page that
 *     never defines `__IMAGINEER_READY__` is captured immediately.
 *   - On `document` CustomEvent `"imagineer:frame"` with `{ detail: { frame,
 *     seconds } }` (and the matching `window.__IMAGINEER_FRAME__` /
 *     `window.__IMAGINEER_SECONDS__` globals) it should render that frame; the
 *     same frame must render identically every time (pure function of seconds).
 *   - The document is self-contained: external network requests are blocked.
 *
 * Readiness and page/runtime errors are soft: they are reported in the
 * diagnostics. Only invalid scenes, hard Chromium/page failures, and
 * cancellation reject. Analysis failures (ffmpeg) are reported as an
 * `inspection_failed` defect while still returning the PNG.
 */
export async function captureStudioInspection(
  options: StudioInspectionOptions,
): Promise<StudioInspectionResult> {
  const scene = assertBrowserScene(options.scene);
  const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const chromiumPath =
    options.chromiumPath ??
    process.env.CHROMIUM_PATH ??
    "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const settleMs = Math.max(0, options.settleMs ?? DEFAULT_SETTLE_MS);
  const maxDomTextChars = Math.min(
    MAX_DOM_TEXT_LIMIT,
    Math.max(0, Math.floor(options.maxDomTextChars ?? MAX_PREVIEW_DOM_TEXT)),
  );
  const plan = inspectionFramePlan(
    scene.durationInFrames,
    scene.fps,
    options.ratios ?? DEFAULT_INSPECTION_RATIOS,
  );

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
    const { page } = opened;

    // Readiness handshake, soft: a scene that never becomes ready is still
    // sampled so the AI can inspect the frames + error and repair it.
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
    const readinessRuntimeError = readiness.runtimeError
      ? readiness.runtimeError
      : readiness.timedOut
        ? `Scene did not become ready within ${readyTimeoutMs}ms.`
        : null;

    throwIfAborted(options.signal);

    const frames: StudioInspectionFrame[] = [];
    const pngs: Buffer[] = [];
    const perFrameDefects: StudioInspectionDefect[] = [];
    let previousRgb: Buffer | null = null;
    let seenPageErrorCount = 0;
    let pageErrorsTruncated = false;

    for (let index = 0; index < plan.length; index++) {
      throwIfAborted(options.signal);
      const target = plan[index];
      if (!target) continue;

      // Deterministic seek: the same event/global contract used by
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
          { frame: target.frame, seconds: target.seconds },
        ),
        options.signal,
      );

      // Two animation frames (the second fires after the first paint) plus a
      // short settle window for deferred canvas / WebGL draws. rAF is
      // best-effort: a page in a non-painting state falls through to settle.
      try {
        await withAbort(
          page.evaluate(
            () =>
              new Promise<void>((resolve) => {
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                );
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

      throwIfAborted(options.signal);

      // DOM/runtime diagnostics. A failure here means the page is gone
      // (closed/crashed) — a hard failure, not a scene defect.
      const dom = await withAbort(collectInspectionDom(page, maxDomTextChars), options.signal);

      throwIfAborted(options.signal);
      const png = await withAbort(page.screenshot({ type: "png" }), options.signal);
      pngs.push(png);

      // Image analysis: decode once with ffmpeg, derive both luma stats (via
      // preview's analyzeRgbFrame) and the RGB sample used for frame diffs.
      let rgb: Buffer | null = null;
      let analysis: LumaAnalysis | null = null;
      let analysisError: string | null = null;
      try {
        rgb = await withAbort(
          decodePngToRgbWithFfmpeg(png, ffmpegPath, options.signal),
          options.signal,
        );
        analysis = analyzeRgbFrame(rgb);
      } catch (error) {
        throwIfAborted(options.signal);
        analysisError = error instanceof Error ? error.message : String(error);
        rgb = null;
        analysis = null;
      }

      // Snapshot page/console errors observed since the previous sample.
      const newPageErrors = opened.pageErrors.slice(seenPageErrorCount);
      seenPageErrorCount = opened.pageErrors.length;
      const framePageErrors = sanitizeErrorList(
        newPageErrors,
        MAX_PAGE_ERROR_RECORDS,
        MAX_PAGE_ERROR_CHARS,
      );
      if (newPageErrors.length > MAX_PAGE_ERROR_RECORDS) pageErrorsTruncated = true;

      const runtimeErrorRaw = dom.runtimeError ?? readinessRuntimeError;
      const runtimeError = runtimeErrorRaw
        ? runtimeErrorRaw.slice(0, MAX_RUNTIME_ERROR_CHARS)
        : null;

      const text = dom.textMetrics;
      const domTextTrimmed = dom.domText.trim();
      const noCanvas = dom.canvasCount === 0;
      const nonBlank = analysis?.nonBlank === true;
      const isBlank = analysis !== null && !analysis.nonBlank;
      // Structural emptiness: blank pixels + no canvas + no visible text.
      const noVisualContent = isBlank && noCanvas && domTextTrimmed.length === 0;
      // "Missing text": DOM text is empty and there is no canvas; covered by
      // no_visual_content when the frame is also blank.
      const missingText = noCanvas && domTextTrimmed.length === 0 && !noVisualContent;
      const hasOverflow = text.overflowCount > 0;
      const hasOffscreen = text.offscreenCount > 0;
      const hasTinyError = text.tinyErrorCount > 0;
      const hasTinyWarning = text.tinyWarningCount > 0;
      const lowContrast =
        analysis !== null &&
        analysis.nonBlank &&
        analysis.lumaStdDev < LOW_CONTRAST_LUMA_STDDEV_THRESHOLD;

      let diffFromPrevious: number | null = null;
      let changedRatioFromPrevious: number | null = null;
      let maxCellDeltaFromPrevious: number | null = null;
      if (rgb !== null && previousRgb !== null) {
        const stats = frameDifferenceStats(previousRgb, rgb);
        diffFromPrevious = stats.meanAbs;
        changedRatioFromPrevious = stats.changedRatio;
        maxCellDeltaFromPrevious = stats.maxCellDelta;
      }
      previousRgb = rgb;

      const frameOk =
        !runtimeError &&
        framePageErrors.list.length === 0 &&
        analysisError === null &&
        nonBlank &&
        !hasOverflow &&
        !hasOffscreen &&
        !hasTinyError &&
        !noVisualContent &&
        !missingText;

      const frame: StudioInspectionFrame = {
        index,
        ratio: target.ratio,
        frame: target.frame,
        seconds: roundTo(target.seconds, 4),
        pngBytes: png.length,
        meanLuma: analysis?.meanLuma ?? null,
        lumaStdDev: analysis?.lumaStdDev ?? null,
        nonBlank,
        domText: dom.domText,
        elementCount: dom.elementCount,
        canvasCount: dom.canvasCount,
        sizedCanvasCount: dom.sizedCanvasCount,
        textMetrics: text,
        pageErrors: framePageErrors.list,
        runtimeError,
        diffFromPrevious,
        changedRatioFromPrevious,
        maxCellDeltaFromPrevious,
        ok: frameOk,
        analysisError,
      };
      frames.push(frame);

      // ---- Frame-scoped defects (ordered for deterministic diagnostics) ----
      if (analysisError !== null) {
        perFrameDefects.push({
          code: "inspection_failed",
          severity: "error",
          frame: target.frame,
          ratio: target.ratio,
          message: `Frame ${target.frame} (ratio ${target.ratio}) could not be analysed: ${analysisError.slice(0, 500)}`,
          detail: { sampleIndex: index, analysisError },
        });
      } else if (analysis && !analysis.nonBlank) {
        perFrameDefects.push({
          code: "blank_frame",
          severity: "error",
          frame: target.frame,
          ratio: target.ratio,
          message: `Frame ${target.frame} (ratio ${target.ratio}) is blank: luma stdDev ${analysis.lumaStdDev} < ${BLANK_LUMA_STDDEV_THRESHOLD}.`,
          detail: {
            sampleIndex: index,
            meanLuma: analysis.meanLuma,
            lumaStdDev: analysis.lumaStdDev,
          },
        });
      }
      if (noVisualContent) {
        perFrameDefects.push({
          code: "no_visual_content",
          severity: "error",
          frame: target.frame,
          ratio: target.ratio,
          message: `Frame ${target.frame} (ratio ${target.ratio}) has no visual content: blank frame, no canvas and no visible DOM text.`,
          detail: { sampleIndex: index, elementCount: dom.elementCount },
        });
      }
      if (missingText) {
        perFrameDefects.push({
          code: "missing_text",
          severity: "error",
          frame: target.frame,
          ratio: target.ratio,
          message: `Frame ${target.frame} (ratio ${target.ratio}) has no visible DOM text and no canvas elements.`,
          detail: { sampleIndex: index, elementCount: dom.elementCount },
        });
      }
      if (hasOverflow) {
        perFrameDefects.push({
          code: "text_overflow",
          severity: "error",
          frame: target.frame,
          ratio: target.ratio,
          message: `Text overflows its container on frame ${target.frame} (ratio ${target.ratio}): ${text.overflowCount} element(s); e.g. ${summarizeTextExample(text.overflow[0])}.`,
          detail: {
            sampleIndex: index,
            count: text.overflowCount,
            examples: text.overflow.slice(0, 5),
          },
        });
      }
      if (hasOffscreen) {
        perFrameDefects.push({
          code: "text_offscreen",
          severity: "error",
          frame: target.frame,
          ratio: target.ratio,
          message: `Text is clipped outside the ${scene.width}x${scene.height} viewport on frame ${target.frame} (ratio ${target.ratio}): ${text.offscreenCount} element(s); e.g. ${summarizeTextExample(text.offscreen[0])}.`,
          detail: {
            sampleIndex: index,
            count: text.offscreenCount,
            examples: text.offscreen.slice(0, 5),
          },
        });
      }
      if (hasTinyError) {
        const examples = text.tiny
          .filter((record) => record.fontSize < TINY_TEXT_ERROR_MAX_PX)
          .slice(0, 5);
        perFrameDefects.push({
          code: "tiny_text",
          severity: "error",
          frame: target.frame,
          ratio: target.ratio,
          message: `Unreadable tiny text (< ${TINY_TEXT_ERROR_MAX_PX}px) on frame ${target.frame} (ratio ${target.ratio}): ${text.tinyErrorCount} element(s); e.g. ${summarizeTextExample(examples[0])}.`,
          detail: {
            sampleIndex: index,
            errorCount: text.tinyErrorCount,
            warningCount: text.tinyWarningCount,
            examples,
          },
        });
      }
      if (hasTinyWarning) {
        const examples = text.tiny
          .filter(
            (record) =>
              record.fontSize >= TINY_TEXT_ERROR_MAX_PX &&
              record.fontSize < TINY_TEXT_WARNING_MAX_PX,
          )
          .slice(0, 5);
        perFrameDefects.push({
          code: "tiny_text",
          severity: "warning",
          frame: target.frame,
          ratio: target.ratio,
          message: `Small text (${TINY_TEXT_ERROR_MAX_PX}–${TINY_TEXT_WARNING_MAX_PX}px) on frame ${target.frame} (ratio ${target.ratio}): ${text.tinyWarningCount} element(s); e.g. ${summarizeTextExample(examples[0])}.`,
          detail: {
            sampleIndex: index,
            errorCount: text.tinyErrorCount,
            warningCount: text.tinyWarningCount,
            examples,
          },
        });
      }
      if (lowContrast && analysis) {
        perFrameDefects.push({
          code: "low_contrast",
          severity: "warning",
          frame: target.frame,
          ratio: target.ratio,
          message: `Low contrast on frame ${target.frame} (ratio ${target.ratio}): luma stdDev ${analysis.lumaStdDev} is below ${LOW_CONTRAST_LUMA_STDDEV_THRESHOLD}.`,
          detail: {
            sampleIndex: index,
            lumaStdDev: analysis.lumaStdDev,
            meanLuma: analysis.meanLuma,
          },
        });
      }

    }

    // ---- Transient opening off-screen text ----
    // Text that is outside the viewport only at the opening/early samples and
    // is fully inside by the midpoint (index >= 2) is treated as an entrance
    // animation: reported as a warning, not an error. Persistent off-screen or
    // later clipping remains an error. (SVG text uses element boxes, not Range.)
    const transientOffscreenIndexes = new Set<number>();
    if (frames.length >= 4) {
      for (const index of [0, 1]) {
        const frame = frames[index];
        if (!frame || frame.textMetrics.offscreenCount <= 0) continue;
        if (frames.slice(2).every((later) => later.textMetrics.offscreenCount === 0)) {
          transientOffscreenIndexes.add(index);
        }
      }
    }
    if (transientOffscreenIndexes.size > 0) {
      for (const defect of perFrameDefects) {
        if (defect.code !== "text_offscreen") continue;
        const sampleIndex = Number(defect.detail?.sampleIndex);
        if (!transientOffscreenIndexes.has(sampleIndex)) continue;
        defect.severity = "warning";
        defect.message = `${defect.message.replace(/^Text is clipped outside/, "Text starts outside")} (entrance animation: back inside the viewport by the midpoint; not a persistent clipping defect).`;
        defect.detail = { ...(defect.detail ?? {}), transient: true };
      }
    }

    // ---- Aggregate defects: page/runtime errors (one per unique message) ----
    const globalDefects: StudioInspectionDefect[] = [];
    const seenPageErrors = new Set<string>();
    for (const frame of frames) {
      for (const message of frame.pageErrors) {
        if (seenPageErrors.has(message)) continue;
        seenPageErrors.add(message);
        globalDefects.push({
          code: "page_error",
          severity: "error",
          frame: frame.frame,
          ratio: frame.ratio,
          message: `Page error: ${message.slice(0, MAX_PAGE_ERROR_CHARS)}`,
          detail: { sampleIndex: frame.index },
        });
      }
    }
    const seenRuntimeErrors = new Set<string>();
    for (const frame of frames) {
      if (!frame.runtimeError || seenRuntimeErrors.has(frame.runtimeError)) continue;
      seenRuntimeErrors.add(frame.runtimeError);
      globalDefects.push({
        code: "runtime_error",
        severity: "error",
        frame: frame.frame,
        ratio: frame.ratio,
        message: `Runtime error: ${frame.runtimeError.slice(0, MAX_PAGE_ERROR_CHARS)}`,
        detail: { sampleIndex: frame.index },
      });
    }

    // ---- Motion / frozen-animation analysis ----
    const pairDiffs: number[] = [];
    const changedRatios: number[] = [];
    const progressedPairs: boolean[] = [];
    for (let i = 1; i < frames.length; i++) {
      const diff = frames[i]?.diffFromPrevious;
      const changedRatio = frames[i]?.changedRatioFromPrevious;
      if (typeof diff === "number") {
        pairDiffs.push(diff);
        const ratio = typeof changedRatio === "number" ? changedRatio : 0;
        changedRatios.push(ratio);
        progressedPairs.push(
          diff >= MOTION_DIFF_THRESHOLD || ratio >= MOTION_CHANGED_RATIO_THRESHOLD,
        );
      }
    }
    const identicalPairs = pairDiffs.filter(
      (diff) => diff <= IDENTICAL_PAIR_DIFF_THRESHOLD,
    ).length;
    const maxDiff = pairDiffs.length > 0 ? Math.max(...pairDiffs) : 0;
    const minDiff = pairDiffs.length > 0 ? Math.min(...pairDiffs) : 0;
    const maxChangedRatio = changedRatios.length > 0 ? Math.max(...changedRatios) : 0;
    const motionApplicable = pairDiffs.length > 0;
    const progressed = motionApplicable ? progressedPairs.some(Boolean) : true;
    const motion: StudioInspectionMotion = {
      progressed,
      maxDiff,
      minDiff,
      identicalPairs,
      pairDiffs,
      applicable: motionApplicable,
      threshold: MOTION_DIFF_THRESHOLD,
      changedRatioThreshold: MOTION_CHANGED_RATIO_THRESHOLD,
      changedRatios,
      maxChangedRatio,
    };
    const motionDefects: StudioInspectionDefect[] = [];
    if (frames.length >= 2 && motionApplicable && !progressed) {
      // Every consecutive pair is identical => frozen; frames differ but by
      // less than the threshold => static (imperceptible motion).
      const allIdentical = identicalPairs === pairDiffs.length;
      motionDefects.push({
        code: allIdentical ? "frozen_animation" : "static_animation",
        severity: "error",
        message: allIdentical
          ? `Scene appears frozen: all ${pairDiffs.length} consecutive frame pair(s) are identical (max RGB diff ${maxDiff} <= ${IDENTICAL_PAIR_DIFF_THRESHOLD}).`
          : `Animation did not progress across ${frames.length} sampled frames: max frame-to-frame RGB diff ${maxDiff} (mean) / ${(maxChangedRatio * 100).toFixed(2)}% cells changed; scene appears static.`,
        detail: {
          pairs: pairDiffs.length,
          maxDiff,
          minDiff,
          identicalPairs,
          threshold: MOTION_DIFF_THRESHOLD,
          pairDiffs,
          maxChangedRatio,
          changedRatioThreshold: MOTION_CHANGED_RATIO_THRESHOLD,
          changedRatios,
        },
      });
    }

    const defects: StudioInspectionDefect[] = [
      ...globalDefects,
      ...perFrameDefects,
      ...motionDefects,
    ];

    // ---- Aggregates ----
    const allPageErrors: string[] = [];
    for (const frame of frames) {
      for (const message of frame.pageErrors) allPageErrors.push(message);
    }
    const pageErrorsSanitized = sanitizeErrorList(
      allPageErrors,
      MAX_PAGE_ERROR_RECORDS,
      MAX_PAGE_ERROR_CHARS,
    );
    pageErrorsTruncated = pageErrorsTruncated || pageErrorsSanitized.truncated;

    const allRuntimeErrors: string[] = [];
    for (const frame of frames) {
      if (frame.runtimeError) allRuntimeErrors.push(frame.runtimeError);
    }
    const runtimeErrorsSanitized = sanitizeErrorList(
      allRuntimeErrors,
      MAX_RUNTIME_ERROR_RECORDS,
      MAX_RUNTIME_ERROR_CHARS,
    );

    const textSummary: StudioInspectionTextSummary = {
      overflowCount: frames.reduce(
        (total, frame) => total + frame.textMetrics.overflowCount,
        0,
      ),
      offscreenCount: frames.reduce(
        (total, frame) =>
          transientOffscreenIndexes.has(frame.index)
            ? total
            : total + frame.textMetrics.offscreenCount,
        0,
      ),
      transientOffscreenCount: frames.reduce(
        (total, frame) =>
          transientOffscreenIndexes.has(frame.index)
            ? total + frame.textMetrics.offscreenCount
            : total,
        0,
      ),
      tinyCount: frames.reduce(
        (total, frame) => total + frame.textMetrics.tinyCount,
        0,
      ),
      tinyErrorCount: frames.reduce(
        (total, frame) => total + frame.textMetrics.tinyErrorCount,
        0,
      ),
      tinyWarningCount: frames.reduce(
        (total, frame) => total + frame.textMetrics.tinyWarningCount,
        0,
      ),
      issues: defects
        .filter(
          (defect) =>
            defect.code === "text_overflow" ||
            defect.code === "text_offscreen" ||
            defect.code === "tiny_text",
        )
        .map((defect) => defect.message)
        .slice(0, MAX_TEXT_SUMMARY_ISSUES),
    };

    const errorCount = defects.filter((defect) => defect.severity === "error").length;
    const diagnostics: StudioInspectionDiagnostics = {
      kind: "studio_inspect",
      ok: errorCount === 0,
      width: scene.width,
      height: scene.height,
      fps: scene.fps,
      durationInFrames: scene.durationInFrames,
      frames,
      motion,
      text: textSummary,
      defects,
      pageErrors: pageErrorsSanitized.list,
      runtimeErrors: runtimeErrorsSanitized.list,
      summary: buildInspectionSummary({ frames, motion, defects }),
      pageErrorsTruncated,
      runtimeErrorsTruncated: runtimeErrorsSanitized.truncated,
    };

    return { pngs, diagnostics };
  } finally {
    await opened?.page.close().catch(() => {});
    await opened?.context.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
