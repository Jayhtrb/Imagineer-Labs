import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Config } from "./config";
import {
  DEFAULT_INSPECTION_RATIOS,
  MOTION_DIFF_THRESHOLD,
  PRIMARY_INSPECTION_RATIO,
  captureStudioInspection,
  inspectionFramePlan,
  meanAbsoluteRgbDiff,
  type StudioInspectionDiagnostics,
} from "./inspect";
import { BROWSER_RENDERS_BUCKET, processJob, type ClaimedJob } from "./worker";

/**
 * Browser/ffmpeg integration tests for the Wave 1.3 multi-frame Studio
 * inspection. Skipped automatically when ffmpeg or a Playwright Chromium build
 * is not available on the machine (e.g. a unit-only CI runner).
 */

function findChromium(): string | null {
  const configured = process.env.CHROMIUM_PATH;
  if (configured && existsSync(configured)) return configured;
  const home = process.env.HOME ?? homedir();
  const direct = [
    join(
      home,
      "Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-x64/chrome-headless-shell",
    ),
    "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
  ];
  for (const candidate of direct) {
    if (existsSync(candidate)) return candidate;
  }
  // Fall back to any Playwright headless-shell revision in the usual caches.
  for (const cache of [
    join(home, "Library/Caches/ms-playwright"),
    join(home, ".cache/ms-playwright"),
  ]) {
    if (!existsSync(cache)) continue;
    let entries: string[] = [];
    try {
      entries = readdirSync(cache);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.startsWith("chromium_headless_shell-")) continue;
      const revisionDir = join(cache, entry);
      let platforms: string[] = [];
      try {
        platforms = readdirSync(revisionDir);
      } catch {
        continue;
      }
      for (const platform of platforms) {
        const executable = join(revisionDir, platform, "chrome-headless-shell");
        if (existsSync(executable)) return executable;
      }
    }
  }
  return null;
}

const chromiumPath = findChromium();
const CHROMIUM = chromiumPath ?? "";
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffmpegAvailable = spawnSync(FFMPEG, ["-version"], { stdio: "ignore" }).status === 0;
const integrationAvailable = chromiumPath !== null && ffmpegAvailable;

// ---------------------------------------------------------------------------
// Test scenes (self-contained; frames are pure functions of `seconds`/`frame`)
// ---------------------------------------------------------------------------

/** Animated Canvas2D scene with a readable 12px label; changes every frame. */
const GOOD_SCENE = `<!doctype html>
<html><head><style>html,body{margin:0;background:#000}canvas{display:block}</style></head>
<body>
<canvas id="stage" width="320" height="180" style="display:block;width:320px;height:180px"></canvas>
<div id="label" style="position:absolute;left:8px;top:8px;color:#fff;font:12px monospace"></div>
<script>
window.__IMAGINEER_READY__ = false;
var canvas = document.getElementById("stage");
var ctx = canvas.getContext("2d");
var label = document.getElementById("label");
function draw(frame, seconds) {
  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, 320, 180);
  ctx.fillStyle = "#ff7a1a";
  ctx.fillRect(24 + frame * 3, 36, 90, 80);
  ctx.fillStyle = "#4de1ff";
  ctx.fillRect(190, Math.round(seconds * 60), 100, 40);
  label.textContent = "inspect frame " + frame + " seconds " + seconds.toFixed(2);
}
function start() {
  document.addEventListener("imagineer:frame", function (event) {
    draw(event.detail.frame, event.detail.seconds);
  });
  draw(0, 0);
  window.__IMAGINEER_READY__ = true;
}
setTimeout(start, 20);
</script></body></html>`;

/** Nonblank Canvas2D scene that ignores the frame event (never changes). */
const STATIC_SCENE = `<!doctype html>
<html><head><style>html,body{margin:0;background:#000}canvas{display:block}</style></head>
<body>
<canvas id="stage" width="320" height="180" style="display:block;width:320px;height:180px"></canvas>
<div id="label" style="position:absolute;left:8px;top:8px;color:#fff;font:12px monospace">static title card</div>
<script>
var canvas = document.getElementById("stage");
var ctx = canvas.getContext("2d");
ctx.fillStyle = "#0b1020";
ctx.fillRect(0, 0, 320, 180);
ctx.fillStyle = "#ff7a1a";
ctx.fillRect(40, 50, 140, 80);
window.__IMAGINEER_READY__ = true;
</script></body></html>`;

const BLANK_SCENE = `<!doctype html>
<html><body style="margin:0;background:#ffffff"></body></html>`;

/** Animated Canvas2D scene that sets __IMAGINEER_ERROR__ and throws every frame. */
const RUNTIME_THROW_SCENE = `<!doctype html>
<html><head><style>html,body{margin:0;background:#000}canvas{display:block}</style></head>
<body>
<canvas id="stage" width="320" height="180" style="display:block;width:320px;height:180px"></canvas>
<div id="label" style="position:absolute;left:8px;top:8px;color:#fff;font:12px monospace">runtime throw</div>
<script>
window.__IMAGINEER_READY__ = false;
var canvas = document.getElementById("stage");
var ctx = canvas.getContext("2d");
function draw(frame) {
  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, 320, 180);
  ctx.fillStyle = "#4de1ff";
  ctx.fillRect(20 + frame * 4, 60, 80, 60);
}
document.addEventListener("imagineer:frame", function (event) {
  draw(event.detail.frame);
  window.__IMAGINEER_ERROR__ = "template failed: boom";
  throw new Error("frame boom");
});
draw(0);
window.__IMAGINEER_READY__ = true;
</script></body></html>`;

/** 16px text in a 200px nowrap overflow-hidden box: clipping via scrollWidth. */
const OVERFLOW_SCENE = `<!doctype html>
<html><body style="margin:0;background:#0b1020;color:#fff;font-family:Helvetica">
<div id="clip" style="position:absolute;left:20px;top:40px;width:200px;white-space:nowrap;overflow:hidden;font-size:16px">This headline is far too long to fit inside its narrow box</div>
<div style="position:absolute;left:20px;top:90px;font-size:14px">ok caption</div>
<script>
var dark = false;
document.addEventListener("imagineer:frame", function () {
  dark = !dark;
  document.body.style.background = dark ? "#16233a" : "#0b1020";
});
window.__IMAGINEER_READY__ = true;
</script></body></html>`;

/** 6px HTML text + 6px SVG text: unreadable typography (tiny_text error). */
const TINY_TEXT_SCENE = `<!doctype html>
<html><body style="margin:0;background:#0b1020;color:#fff;font-family:Helvetica">
<div style="position:absolute;left:20px;top:30px;font-size:6px">tiny fine print that should be readable</div>
<svg width="320" height="40" style="position:absolute;left:0;top:120px">
  <text x="10" y="20" font-size="6" fill="#ffffff">svg tiny text</text>
</svg>
<div style="position:absolute;left:20px;top:70px;font-size:14px">readable caption</div>
<script>
var dark = false;
document.addEventListener("imagineer:frame", function () {
  dark = !dark;
  document.body.style.background = dark ? "#16233a" : "#0b1020";
});
window.__IMAGINEER_READY__ = true;
</script></body></html>`;

/** 9px text (between 8px and 10px): tiny_text warning only. */
const SMALL_TEXT_SCENE = `<!doctype html>
<html><body style="margin:0;background:#0b1020;color:#fff;font-family:Helvetica">
<div style="position:absolute;left:20px;top:30px;font-size:9px">small but above the 8px error threshold</div>
<div style="position:absolute;left:20px;top:70px;font-size:14px">readable caption</div>
<script>
var dark = false;
document.addEventListener("imagineer:frame", function () {
  dark = !dark;
  document.body.style.background = dark ? "#16233a" : "#0b1020";
});
window.__IMAGINEER_READY__ = true;
</script></body></html>`;

/** CSS-only animated scene with no text and no canvas: missing_text. */
const NO_TEXT_SCENE = `<!doctype html>
<html><body style="margin:0;background:#101820">
<div id="box" style="position:absolute;left:20px;top:30px;width:120px;height:80px;background:#ff7a1a"></div>
<script>
document.addEventListener("imagineer:frame", function (event) {
  document.getElementById("box").style.left = (20 + event.detail.frame * 2) + "px";
});
window.__IMAGINEER_READY__ = true;
</script></body></html>`;


/** Two text elements outside the viewport (left and right edges). */
const OFFSCREEN_SCENE = `<!doctype html>
<html><body style="margin:0;background:#0b1020;color:#fff;font-family:Helvetica">
<div style="position:absolute;left:-60px;top:40px;font-size:16px">clipped off the left edge</div>
<div style="position:absolute;left:250px;top:100px;width:200px;font-size:16px">right overflow text</div>
<script>
var dark = false;
document.addEventListener("imagineer:frame", function () {
  dark = !dark;
  document.body.style.background = dark ? "#16233a" : "#0b1020";
});
window.__IMAGINEER_READY__ = true;
</script></body></html>`;

/** Dim but visible Canvas2D animation (luma stdDev between 4 and 10). */
const LOW_CONTRAST_SCENE = `<!doctype html>
<html><head><style>html,body{margin:0;background:#000}canvas{display:block}</style></head>
<body>
<canvas id="c" width="320" height="180" style="display:block;width:320px;height:180px"></canvas>
<script>
var ctx = document.getElementById("c").getContext("2d");
function draw(frame) {
  ctx.fillStyle = "rgb(20,20,20)";
  ctx.fillRect(0, 0, 320, 180);
  ctx.fillStyle = frame % 2 === 0 ? "rgb(32,32,32)" : "rgb(34,34,34)";
  ctx.fillRect(0, 0, 160, 180);
}
document.addEventListener("imagineer:frame", function (event) {
  draw(event.detail.frame);
});
draw(0);
window.__IMAGINEER_READY__ = true;
</script></body></html>`;

/** Mostly static scene whose only change is below the motion threshold. */
const SUBTLE_MOTION_SCENE = `<!doctype html>
<html><head><style>html,body{margin:0;background:#000}canvas{display:block}</style></head>
<body>
<canvas id="c" width="320" height="180" style="display:block;width:320px;height:180px"></canvas>
<script>
var ctx = document.getElementById("c").getContext("2d");
function draw(frame) {
  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, 320, 180);
  ctx.fillStyle = "#ff7a1a";
  ctx.fillRect(20, 20, 100, 80);
  ctx.fillStyle = frame % 2 === 0 ? "#646464" : "#6e6e6e";
  ctx.fillRect(200, 80, 30, 30);
}
document.addEventListener("imagineer:frame", function (event) {
  draw(event.detail.frame);
});
draw(0);
window.__IMAGINEER_READY__ = true;
</script></body></html>`;

const NEVER_READY_SCENE = `<!doctype html>
<html><body style="margin:0;background:#000;color:#ff7a1a;font:28px Helvetica">
<div style="padding:24px">never ready</div>
<script>window.__IMAGINEER_READY__ = false;</script></body></html>`;

function makeScene(html: string, durationInFrames = 40) {
  return { html, width: 320, height: 180, fps: 30, durationInFrames };
}

function defectCodes(diagnostics: StudioInspectionDiagnostics): string[] {
  return diagnostics.defects.map((defect) => defect.code);
}

// ---------------------------------------------------------------------------
// Pure helpers (no browser / ffmpeg required)
// ---------------------------------------------------------------------------

describe("inspection frame plan", () => {
  it("maps the default ratios to opening/early/midpoint/late/closing frames", () => {
    expect([...DEFAULT_INSPECTION_RATIOS]).toEqual([0.04, 0.18, 0.35, 0.62, 0.9]);
    expect(PRIMARY_INSPECTION_RATIO).toBe(0.35);
    const plan = inspectionFramePlan(40, 30);
    expect(plan.map((entry) => entry.ratio)).toEqual([0.04, 0.18, 0.35, 0.62, 0.9]);
    expect(plan.map((entry) => entry.frame)).toEqual([2, 7, 14, 25, 36]);
    expect(plan[2]?.seconds).toBeCloseTo(14 / 30, 10);
  });

  it("clamps ratios to 0–1 and dedupes frames for tiny durations", () => {
    expect(inspectionFramePlan(1, 30).map((entry) => entry.frame)).toEqual([0]);
    expect(inspectionFramePlan(2, 30)).toEqual([
      { ratio: 0.04, frame: 0, seconds: 0 },
      { ratio: 0.35, frame: 1, seconds: 1 / 30 },
    ]);
    // Extreme ratios clamp to the first/last frame and collapse duplicates.
    expect(inspectionFramePlan(30, 30, [-1, 0, 5, 0.5]).map((entry) => entry.frame)).toEqual([
      0, 29, 15,
    ]);
    // Non-finite ratios are ignored; an empty list falls back to the defaults.
    expect(inspectionFramePlan(40, 30, [Number.NaN, 0.5]).map((entry) => entry.frame)).toEqual([20]);
    expect(inspectionFramePlan(40, 30, []).map((entry) => entry.frame)).toEqual([2, 7, 14, 25, 36]);
  });

  it("rejects invalid durations", () => {
    expect(() => inspectionFramePlan(0, 30)).toThrow(/positive integer durationInFrames/);
    expect(() => inspectionFramePlan(1.5, 30)).toThrow(/positive integer durationInFrames/);
    expect(() => inspectionFramePlan(30, 0)).toThrow(/positive fps/);
  });
});

describe("frame-difference analysis", () => {
  it("returns the mean absolute RGB channel difference on the 0–255 scale", () => {
    expect(meanAbsoluteRgbDiff(new Uint8Array([0, 0, 0]), new Uint8Array([0, 0, 0]))).toBe(0);
    expect(
      meanAbsoluteRgbDiff(new Uint8Array([0, 0, 0]), new Uint8Array([255, 255, 255])),
    ).toBe(255);
    // (10 + 20 + 30) / 3 = 20.
    expect(
      meanAbsoluteRgbDiff(new Uint8Array([0, 0, 0]), new Uint8Array([10, 20, 30])),
    ).toBe(20);
    // Half the channels change by 10: (10 + 0 + 0 ... ) averaged over 6 channels.
    expect(
      meanAbsoluteRgbDiff(
        new Uint8Array([0, 0, 0, 0, 0, 0]),
        new Uint8Array([10, 0, 0, 10, 0, 0]),
      ),
    ).toBe(3.333);
    expect(MOTION_DIFF_THRESHOLD).toBe(0.8);
  });

  it("rejects non-RGB or mismatched buffers", () => {
    expect(() => meanAbsoluteRgbDiff(new Uint8Array(4), new Uint8Array(4))).toThrow(
      /non-empty RGB24/,
    );
    expect(() =>
      meanAbsoluteRgbDiff(new Uint8Array([0, 0, 0]), new Uint8Array([0, 0, 0, 0, 0, 0])),
    ).toThrow(/equal buffer lengths/);
    expect(() =>
      meanAbsoluteRgbDiff("nope" as unknown as Uint8Array, new Uint8Array([0, 0, 0])),
    ).toThrow(/two Uint8Array/);
  });
});

describe("captureStudioInspection input validation / cancellation", () => {
  it("rejects an invalid scene before launching a browser", async () => {
    await expect(
      captureStudioInspection({
        scene: { html: "", width: 320, height: 180, fps: 30, durationInFrames: 30 },
      }),
    ).rejects.toThrow(/Invalid browser scene/);
  });

  it("rejects immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      captureStudioInspection({ scene: makeScene(GOOD_SCENE), signal: controller.signal }),
    ).rejects.toThrow(/Inspection canceled/);
  });
});

// ---------------------------------------------------------------------------
// Chromium + ffmpeg integration
// ---------------------------------------------------------------------------

const describeIntegration = describe.skipIf(!integrationAvailable);

describeIntegration("captureStudioInspection (Chromium + ffmpeg integration)", () => {
  it("samples 5 milestones of an animated scene and reports ok with progressed motion", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(GOOD_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 5000,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.kind).toBe("studio_inspect");
    expect(diagnostics.ok).toBe(true);
    expect(diagnostics.defects).toEqual([]);
    expect(diagnostics.summary).toMatch(/passed/);
    expect(diagnostics.width).toBe(320);
    expect(diagnostics.height).toBe(180);
    expect(diagnostics.fps).toBe(30);
    expect(diagnostics.durationInFrames).toBe(40);

    expect(result.pngs).toHaveLength(5);
    expect(diagnostics.frames).toHaveLength(5);
    expect(diagnostics.frames.map((frame) => frame.frame)).toEqual([2, 7, 14, 25, 36]);
    expect(diagnostics.frames.map((frame) => frame.ratio)).toEqual([0.04, 0.18, 0.35, 0.62, 0.9]);
    expect(diagnostics.frames.map((frame) => frame.index)).toEqual([0, 1, 2, 3, 4]);

    diagnostics.frames.forEach((frame, index) => {
      const png = result.pngs[index];
      if (!png) throw new Error(`missing PNG ${index}`);
      expect(frame.pngBytes).toBe(png.length);
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(png.readUInt32BE(16)).toBe(320);
      expect(png.readUInt32BE(20)).toBe(180);
      expect(frame.ok).toBe(true);
      expect(frame.nonBlank).toBe(true);
      expect(frame.meanLuma).toBeTypeOf("number");
      expect(frame.lumaStdDev).toBeGreaterThanOrEqual(4);
      expect(frame.pageErrors).toEqual([]);
      expect(frame.runtimeError).toBeNull();
      expect(frame.analysisError).toBeNull();
      expect(frame.domText).toContain(`inspect frame ${frame.frame}`);
      expect(frame.elementCount).toBeGreaterThan(0);
      expect(frame.canvasCount).toBe(1);
      expect(frame.sizedCanvasCount).toBe(1);
      // The label is the only text element: 12px, no overflow/clipping.
      expect(frame.textMetrics.checked).toBe(1);
      expect(frame.textMetrics.overflowCount).toBe(0);
      expect(frame.textMetrics.offscreenCount).toBe(0);
      expect(frame.textMetrics.tinyCount).toBe(0);
      expect(frame.textMetrics.minFontSize).toBe(12);
      expect(frame.textMetrics.maxFontSize).toBe(12);
    });

    // The first frame has no predecessor; the rest have a positive RGB diff.
    expect(diagnostics.frames[0]?.diffFromPrevious).toBeNull();
    for (const frame of diagnostics.frames.slice(1)) {
      expect(frame.diffFromPrevious).toBeTypeOf("number");
      expect(frame.diffFromPrevious ?? 0).toBeGreaterThanOrEqual(MOTION_DIFF_THRESHOLD);
    }

    expect(diagnostics.motion.applicable).toBe(true);
    expect(diagnostics.motion.progressed).toBe(true);
    expect(diagnostics.motion.pairDiffs).toHaveLength(4);
    expect(diagnostics.motion.maxDiff).toBeGreaterThanOrEqual(MOTION_DIFF_THRESHOLD);
    expect(diagnostics.motion.minDiff).toBeGreaterThanOrEqual(MOTION_DIFF_THRESHOLD);
    expect(diagnostics.motion.identicalPairs).toBe(0);
    expect(diagnostics.motion.threshold).toBe(MOTION_DIFF_THRESHOLD);

    expect(diagnostics.text).toMatchObject({
      overflowCount: 0,
      offscreenCount: 0,
      tinyCount: 0,
      issues: [],
    });
    expect(diagnostics.pageErrors).toEqual([]);
    expect(diagnostics.runtimeErrors).toEqual([]);
  }, 30_000);

  it("flags a static nonblank scene as frozen animation", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(STATIC_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 5000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    // Every frame renders but none changes: frozen (not merely static) + nonblank.
    expect(defectCodes(diagnostics)).toEqual(["frozen_animation"]);
    const freeze = diagnostics.defects[0];
    expect(freeze?.severity).toBe("error");
    expect(freeze?.message).toMatch(/frozen/i);
    expect(diagnostics.motion.applicable).toBe(true);
    expect(diagnostics.motion.progressed).toBe(false);
    expect(diagnostics.motion.maxDiff).toBe(0);
    expect(diagnostics.motion.minDiff).toBe(0);
    expect(diagnostics.motion.identicalPairs).toBe(4);
    expect(diagnostics.motion.pairDiffs).toEqual([0, 0, 0, 0]);
    diagnostics.frames.forEach((frame) => {
      expect(frame.nonBlank).toBe(true);
      expect(frame.ok).toBe(true);
      expect(frame.diffFromPrevious).toBe(frame.index === 0 ? null : 0);
      expect(frame.runtimeError).toBeNull();
      expect(frame.pageErrors).toEqual([]);
    });
    expect(result.pngs).toHaveLength(5);
  }, 30_000);

  it("reports blank frames for an empty scene", async () => {
    const result = await captureStudioInspection({
      scene: { html: BLANK_SCENE, width: 320, height: 180, fps: 30, durationInFrames: 30 },
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 50,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    expect(defectCodes(diagnostics)).toContain("blank_frame");
    expect(defectCodes(diagnostics)).toContain("no_visual_content");
    expect(defectCodes(diagnostics)).not.toContain("missing_text");
    const blankDefects = diagnostics.defects.filter((defect) => defect.code === "blank_frame");
    expect(blankDefects).toHaveLength(5);
    expect(blankDefects[0]?.severity).toBe("error");
    expect(blankDefects[0]?.ratio).toBe(0.04);
    expect(blankDefects[0]?.frame).toBe(1);
    diagnostics.frames.forEach((frame) => {
      expect(frame.nonBlank).toBe(false);
      expect(frame.meanLuma).toBe(255);
      expect(frame.lumaStdDev).toBe(0);
      expect(frame.ok).toBe(false);
      expect(frame.analysisError).toBeNull();
      expect(frame.canvasCount).toBe(0);
      expect(frame.domText).toBe("");
    });
    // Blank frames are identical, so motion cannot progress either.
    expect(diagnostics.motion.progressed).toBe(false);
    expect(result.pngs).toHaveLength(5);
  }, 30_000);

  it("reports runtime and page errors without failing the capture", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(RUNTIME_THROW_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    // Errors are collected, not thrown: frames and PNGs are still returned.
    expect(result.pngs).toHaveLength(5);
    expect(diagnostics.frames).toHaveLength(5);

    const runtimeDefects = diagnostics.defects.filter((defect) => defect.code === "runtime_error");
    expect(runtimeDefects).toHaveLength(1);
    expect(runtimeDefects[0]?.severity).toBe("error");
    expect(runtimeDefects[0]?.message).toContain("template failed: boom");
    expect(runtimeDefects[0]?.frame).toBe(2);
    expect(runtimeDefects[0]?.ratio).toBe(0.04);

    const pageDefects = diagnostics.defects.filter((defect) => defect.code === "page_error");
    expect(pageDefects).toHaveLength(1);
    expect(pageDefects[0]?.message).toContain("frame boom");

    expect(diagnostics.runtimeErrors).toEqual(["template failed: boom"]);
    expect(diagnostics.pageErrors.some((message) => message.includes("frame boom"))).toBe(true);
    expect(diagnostics.frames.map((frame) => frame.index)).toEqual([0, 1, 2, 3, 4]);
    diagnostics.frames.forEach((frame) => {
      expect(frame.runtimeError).toBe("template failed: boom");
      expect(frame.pageErrors.some((message) => message.includes("frame boom"))).toBe(true);
      expect(frame.nonBlank).toBe(true);
      expect(frame.ok).toBe(false);
    });
    // The drawing still advances, so no static/frozen defect is added.
    expect(diagnostics.motion.progressed).toBe(true);
    expect(defectCodes(diagnostics)).not.toContain("static_animation");
    expect(defectCodes(diagnostics)).not.toContain("frozen_animation");
    expect(diagnostics.summary).toMatch(/failed/);
  }, 30_000);

  it("reports ffmpeg analysis failures as inspection_failed while still returning PNGs", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(GOOD_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: "/nonexistent/ffmpeg-wave13-inspect",
      readyTimeoutMs: 3000,
      settleMs: 20,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    expect(defectCodes(diagnostics)).toEqual([
      "inspection_failed",
      "inspection_failed",
      "inspection_failed",
      "inspection_failed",
      "inspection_failed",
    ]);
    expect(diagnostics.defects.every((defect) => defect.severity === "error")).toBe(true);
    expect(diagnostics.frames).toHaveLength(5);
    expect(result.pngs).toHaveLength(5);
    diagnostics.frames.forEach((frame, index) => {
      expect(frame.meanLuma).toBeNull();
      expect(frame.lumaStdDev).toBeNull();
      expect(frame.nonBlank).toBe(false);
      expect(frame.ok).toBe(false);
      expect(frame.diffFromPrevious).toBeNull();
      expect(frame.analysisError).toMatch(/Could not start ffmpeg/);
      expect(frame.pngBytes).toBe(result.pngs[index]?.length);
      // Analysis failure is not misreported as a blank frame.
      expect(defectCodes(diagnostics)).not.toContain("blank_frame");
    });
    expect(diagnostics.motion.applicable).toBe(false);
    expect(diagnostics.motion.progressed).toBe(true);
    expect(diagnostics.motion.pairDiffs).toEqual([]);
    expect(diagnostics.summary).toMatch(/failed/);
  }, 30_000);

  it("detects text overflow in a clipped nowrap container", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(OVERFLOW_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    // One text_overflow defect per sampled frame (all 5 frames overflow).
    expect(defectCodes(diagnostics)).toEqual([
      "text_overflow",
      "text_overflow",
      "text_overflow",
      "text_overflow",
      "text_overflow",
    ]);

    const firstDefect = diagnostics.defects[0];
    expect(firstDefect?.severity).toBe("error");
    expect(firstDefect?.frame).toBe(2);
    expect(firstDefect?.ratio).toBe(0.04);
    expect(firstDefect?.message).toMatch(/overflows/i);

    diagnostics.frames.forEach((frame) => {
      expect(frame.nonBlank).toBe(true);
      expect(frame.ok).toBe(false);
      expect(frame.textMetrics.overflowCount).toBeGreaterThanOrEqual(1);
      expect(frame.textMetrics.overflow).not.toHaveLength(0);
      const record = frame.textMetrics.overflow[0];
      expect(record?.tag).toBe("div");
      expect(record?.text).toContain("This headline is far too long");
      expect(record?.fontSize).toBe(16);
      expect(record?.clientWidth).toBe(200);
      expect(record?.scrollWidth).toBeGreaterThan(202);
      expect(record?.reasons).toContain("overflow-x");
      expect(record?.rect.width).toBe(200);
      // The clipped text element itself is inside the viewport; it is not
      // misclassified as offscreen.
      expect(frame.textMetrics.offscreenCount).toBe(0);
      expect(frame.textMetrics.tinyCount).toBe(0);
    });
    expect(diagnostics.text.overflowCount).toBeGreaterThanOrEqual(5);
    expect(diagnostics.text.overflowCount).toBe(
      diagnostics.frames.reduce(
        (total, frame) => total + frame.textMetrics.overflowCount,
        0,
      ),
    );
    expect(diagnostics.text.issues.length).toBeGreaterThan(0);
    expect(diagnostics.text.issues[0]).toMatch(/overflow/i);
    // Background alternates, so the animation progresses.
    expect(diagnostics.motion.progressed).toBe(true);
  }, 30_000);

  it("flags tiny text below 8px as an error (HTML and SVG text)", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(TINY_TEXT_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    expect(defectCodes(diagnostics)).toEqual([
      "tiny_text",
      "tiny_text",
      "tiny_text",
      "tiny_text",
      "tiny_text",
    ]);
    const defect = diagnostics.defects[0];
    expect(defect?.severity).toBe("error");
    expect(defect?.message).toMatch(/< 8px/);
    expect(defect?.message).toMatch(/Unreadable tiny text/);

    const first = diagnostics.frames[0];
    expect(first).toBeDefined();
    expect(first?.textMetrics.tinyErrorCount).toBeGreaterThanOrEqual(2);
    expect(first?.textMetrics.tinyWarningCount).toBe(0);
    expect(first?.textMetrics.tinyCount).toBe(first?.textMetrics.tinyErrorCount);
    expect(first?.textMetrics.minFontSize).toBe(6);
    expect(first?.textMetrics.maxFontSize).toBe(14);
    // HTML <div> + SVG <text> (the nested <tspan> is covered by <text>).
    expect(first?.textMetrics.tiny.map((record) => record.tag)).toEqual(
      expect.arrayContaining(["div", "text"]),
    );
    expect(first?.textMetrics.tiny.every((record) => record.fontSize === 6)).toBe(true);
    expect(first?.ok).toBe(false);
    expect(diagnostics.text.tinyErrorCount).toBeGreaterThanOrEqual(10);
    expect(diagnostics.motion.progressed).toBe(true);

    // Tiny but readable (8–10px) text is only a warning, not a failure.
    const small = await captureStudioInspection({
      scene: makeScene(SMALL_TEXT_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const smallDiagnostics = small.diagnostics;
    expect(smallDiagnostics.ok).toBe(true);
    expect(defectCodes(smallDiagnostics)).toEqual([
      "tiny_text",
      "tiny_text",
      "tiny_text",
      "tiny_text",
      "tiny_text",
    ]);
    expect(smallDiagnostics.defects.every((defect) => defect.severity === "warning")).toBe(true);
    const warning = smallDiagnostics.defects[0];
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toMatch(/Small text/);
    expect(smallDiagnostics.text.tinyErrorCount).toBe(0);
    expect(smallDiagnostics.text.tinyWarningCount).toBe(5);
    expect(smallDiagnostics.frames.every((frame) => frame.ok)).toBe(true);
  }, 45_000);

  it("reports missing text when there is no DOM text and no canvas", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(NO_TEXT_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    expect(defectCodes(diagnostics)).toEqual([
      "missing_text",
      "missing_text",
      "missing_text",
      "missing_text",
      "missing_text",
    ]);
    expect(diagnostics.defects[0]?.severity).toBe("error");
    expect(diagnostics.defects[0]?.message).toMatch(/no visible DOM text and no canvas/i);
    diagnostics.frames.forEach((frame) => {
      expect(frame.canvasCount).toBe(0);
      expect(frame.domText).toBe("");
      expect(frame.nonBlank).toBe(true);
      expect(frame.ok).toBe(false);
    });
    expect(diagnostics.motion.progressed).toBe(true);
    expect(result.pngs).toHaveLength(5);
  }, 30_000);

  it("does not require motion progression for a single-frame scene", async () => {
    const result = await captureStudioInspection({
      scene: { html: GOOD_SCENE, width: 320, height: 180, fps: 30, durationInFrames: 1 },
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(true);
    expect(diagnostics.defects).toEqual([]);
    expect(result.pngs).toHaveLength(1);
    expect(diagnostics.frames).toHaveLength(1);
    const only = diagnostics.frames[0];
    expect(only?.frame).toBe(0);
    expect(only?.ratio).toBe(0.04);
    expect(only?.seconds).toBe(0);
    expect(only?.diffFromPrevious).toBeNull();
    expect(only?.nonBlank).toBe(true);
    expect(only?.ok).toBe(true);
    expect(only?.domText).toContain("inspect frame 0");
    expect(diagnostics.motion.applicable).toBe(false);
    expect(diagnostics.motion.progressed).toBe(true);
    expect(diagnostics.motion.pairDiffs).toEqual([]);
    expect(diagnostics.motion.maxDiff).toBe(0);
    expect(diagnostics.motion.minDiff).toBe(0);
    expect(diagnostics.motion.identicalPairs).toBe(0);
    expect(diagnostics.summary).toMatch(/single-frame/);
  }, 30_000);

  it("flags text clipped outside the viewport as text_offscreen", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(OFFSCREEN_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    expect(defectCodes(diagnostics)).toEqual([
      "text_offscreen",
      "text_offscreen",
      "text_offscreen",
      "text_offscreen",
      "text_offscreen",
    ]);
    expect(diagnostics.defects[0]?.severity).toBe("error");
    expect(diagnostics.defects[0]?.frame).toBe(2);
    expect(diagnostics.defects[0]?.ratio).toBe(0.04);
    expect(diagnostics.defects[0]?.message).toMatch(/outside the 320x180 viewport/i);

    const first = diagnostics.frames[0];
    expect(first).toBeDefined();
    expect(first?.textMetrics.offscreenCount).toBe(2);
    const records = first?.textMetrics.offscreen ?? [];
    expect(records).toHaveLength(2);
    expect(records.every((record) => record.reasons.includes("offscreen"))).toBe(true);
    expect(records[0]?.rect.left).toBeLessThan(0);
    expect(records[1]?.rect.right).toBeGreaterThan(320);
    // The offscreen text does not falsely trigger overflow on the inline box.
    expect(first?.textMetrics.overflowCount).toBe(0);
    expect(first?.textMetrics.tinyCount).toBe(0);
    expect(diagnostics.text.offscreenCount).toBe(10);
    expect(diagnostics.motion.progressed).toBe(true);
  }, 30_000);

  it("warns about low contrast without failing a dim but visible animation", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(LOW_CONTRAST_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(true);
    expect(defectCodes(diagnostics)).toEqual([
      "low_contrast",
      "low_contrast",
      "low_contrast",
      "low_contrast",
      "low_contrast",
    ]);
    expect(diagnostics.defects.every((defect) => defect.severity === "warning")).toBe(true);
    diagnostics.frames.forEach((frame) => {
      expect(frame.nonBlank).toBe(true);
      expect(frame.lumaStdDev).toBeGreaterThanOrEqual(4);
      expect(frame.lumaStdDev).toBeLessThan(10);
      expect(frame.ok).toBe(true);
    });
    expect(diagnostics.motion.progressed).toBe(true);
  }, 30_000);

  it("flags frames that differ only below the threshold as static_animation", async () => {
    const result = await captureStudioInspection({
      scene: makeScene(SUBTLE_MOTION_SCENE),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    expect(defectCodes(diagnostics)).toEqual(["static_animation"]);
    expect(diagnostics.motion.applicable).toBe(true);
    expect(diagnostics.motion.progressed).toBe(false);
    expect(diagnostics.motion.identicalPairs).toBe(0);
    expect(diagnostics.motion.maxDiff).toBeGreaterThan(0);
    expect(diagnostics.motion.maxDiff).toBeLessThan(MOTION_DIFF_THRESHOLD);
    expect(diagnostics.defects[0]?.severity).toBe("error");
    expect(diagnostics.defects[0]?.message).toMatch(/did not progress/i);
    expect(diagnostics.frames.every((frame) => frame.nonBlank && frame.ok)).toBe(true);
    expect(diagnostics.frames[1]?.diffFromPrevious).toBeGreaterThan(0);
  }, 30_000);

  it("rejects with a cancel error when aborted before the frames finish", async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 150);
    try {
      await expect(
        captureStudioInspection({
          scene: makeScene(GOOD_SCENE),
          chromiumPath: CHROMIUM,
          ffmpegPath: FFMPEG,
          readyTimeoutMs: 3000,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/Inspection canceled/);
    } finally {
      clearTimeout(timer);
    }
  }, 30_000);

  it("honors a custom ratios list and dedupes a 2-frame scene", async () => {
    const result = await captureStudioInspection({
      scene: { html: GOOD_SCENE, width: 320, height: 180, fps: 30, durationInFrames: 2 },
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;

    // 5 default ratios collapse to frames 0 and 1 (two distinct, changing frames).
    expect(diagnostics.frames.map((frame) => frame.frame)).toEqual([0, 1]);
    expect(diagnostics.frames.map((frame) => frame.ratio)).toEqual([0.04, 0.35]);
    expect(result.pngs).toHaveLength(2);
    expect(diagnostics.frames[1]?.diffFromPrevious ?? 0).toBeGreaterThan(0);
    // Frame 0 and 1 move the orange rect by 3px; the 64x36 diff may or may not
    // cross the threshold, so only assert the plan/dedupe contract and shape.
    expect(diagnostics.motion.pairDiffs).toHaveLength(1);
    expect(diagnostics.motion.applicable).toBe(true);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Worker integration (fake Supabase)
// ---------------------------------------------------------------------------

interface RecordedUpdate {
  table: string;
  payload: Record<string, unknown>;
}

interface RecordedUpload {
  bucket: string;
  path: string;
  body: Buffer;
  options: { contentType?: string; upsert?: boolean } | undefined;
}

interface FakeDbOptions {
  productionRunStatus?: string | null;
}

/** Minimal in-memory stand-in for the Supabase client used by processJob. */
function createFakeDb(options: FakeDbOptions = {}) {
  const updates: RecordedUpdate[] = [];
  const uploads: RecordedUpload[] = [];
  const db = {
    from(table: string) {
      return {
        update(payload: Record<string, unknown>) {
          updates.push({ table, payload });
          return { eq: async () => ({ error: null }) };
        },
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => ({
                  data:
                    table === "production_runs" && options.productionRunStatus
                      ? { status: options.productionRunStatus }
                      : null,
                  error: null,
                }),
              };
            },
          };
        },
      };
    },
    storage: {
      from(bucket: string) {
        return {
          upload: async (
            path: string,
            body: Buffer,
            uploadOptions?: { contentType?: string; upsert?: boolean },
          ) => {
            uploads.push({ bucket, path, body, options: uploadOptions });
            return { data: { path }, error: null };
          },
        };
      },
    },
  };
  return { db: db as unknown as SupabaseClient, updates, uploads };
}

function inspectJob(overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    id: "job-studio-inspect-1",
    workspace_id: "ws-test",
    scene_html: GOOD_SCENE,
    width: 320,
    height: 180,
    fps: 30,
    duration_in_frames: 40,
    engine: "studio_inspect",
    production_run_id: null,
    ...overrides,
  };
}

function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    FFMPEG_PATH: FFMPEG,
    CHROMIUM_PATH: CHROMIUM,
    CONCURRENCY: 1,
    POLL_INTERVAL_MS: 5000,
    RENDER_TIMEOUT_MS: 30_000,
    BROWSER_RENDER_SINGLE_PROCESS: false,
    ...overrides,
  };
}

describeIntegration("processJob for studio_inspect (worker integration)", () => {
  it("uploads all 5 PNGs, uses the middle frame as storage_path and marks the job done", async () => {
    const { db, updates, uploads } = createFakeDb();
    await processJob(db, inspectJob(), testConfig());

    expect(uploads).toHaveLength(5);
    expect(uploads.map((upload) => upload.path)).toEqual([
      "ws-test/job-studio-inspect-1-f0.png",
      "ws-test/job-studio-inspect-1-f1.png",
      "ws-test/job-studio-inspect-1-f2.png",
      "ws-test/job-studio-inspect-1-f3.png",
      "ws-test/job-studio-inspect-1-f4.png",
    ]);
    uploads.forEach((upload) => {
      expect(upload.bucket).toBe(BROWSER_RENDERS_BUCKET);
      expect(upload.options).toEqual({ contentType: "image/png", upsert: true });
      expect(upload.body.subarray(1, 4).toString()).toBe("PNG");
      expect(upload.body.length).toBeGreaterThan(0);
    });

    const done = updates.find((update) => update.payload.status === "done");
    expect(done).toBeDefined();
    expect(done?.table).toBe("browser_render_jobs");
    // Primary frame = sampled frame nearest 35% (index 2, scene frame 14).
    expect(done?.payload.storage_path).toBe("ws-test/job-studio-inspect-1-f2.png");
    expect(done?.payload.progress).toBe(1);
    expect(done?.payload.error).toBeNull();
    expect(typeof done?.payload.finished_at).toBe("string");

    const probe = done?.payload.media_probe as StudioInspectionDiagnostics;
    expect(probe.kind).toBe("studio_inspect");
    expect(probe.ok).toBe(true);
    expect(probe.width).toBe(320);
    expect(probe.height).toBe(180);
    expect(probe.fps).toBe(30);
    expect(probe.durationInFrames).toBe(40);
    expect(probe.frames).toHaveLength(5);
    expect(probe.frames.map((frame) => frame.frame)).toEqual([2, 7, 14, 25, 36]);
    expect(probe.frames.map((frame) => frame.storagePath)).toEqual([
      "ws-test/job-studio-inspect-1-f0.png",
      "ws-test/job-studio-inspect-1-f1.png",
      "ws-test/job-studio-inspect-1-f2.png",
      "ws-test/job-studio-inspect-1-f3.png",
      "ws-test/job-studio-inspect-1-f4.png",
    ]);
    probe.frames.forEach((frame, index) => {
      // pngBytes matches the uploaded PNG for that sample.
      expect(frame.pngBytes).toBe(uploads[index]?.body.length);
    });
    expect(probe.motion.progressed).toBe(true);
    expect(probe.defects).toEqual([]);
    expect((probe as unknown as Record<string, unknown>).png).toBeUndefined();

    expect(updates.some((update) => update.payload.status === "failed")).toBe(false);
  }, 30_000);

  it("marks the job done with ok=false diagnostics for scene defects (no failure)", async () => {
    const { db, updates, uploads } = createFakeDb();
    await processJob(
      db,
      inspectJob({ id: "job-studio-inspect-static", scene_html: STATIC_SCENE }),
      testConfig(),
    );

    expect(uploads).toHaveLength(5);
    const done = updates.find((update) => update.payload.status === "done");
    expect(done).toBeDefined();
    const probe = done?.payload.media_probe as StudioInspectionDiagnostics;
    expect(probe.kind).toBe("studio_inspect");
    expect(probe.ok).toBe(false);
    expect(probe.defects.map((defect) => defect.code)).toEqual(["frozen_animation"]);
    expect(done?.payload.storage_path).toBe("ws-test/job-studio-inspect-static-f2.png");
    expect(updates.some((update) => update.payload.status === "failed")).toBe(false);
  }, 30_000);

  it("marks the job failed and uploads nothing when RENDER_TIMEOUT_MS elapses", async () => {
    const { db, updates, uploads } = createFakeDb();
    await processJob(
      db,
      inspectJob({ id: "job-studio-inspect-timeout", scene_html: NEVER_READY_SCENE }),
      testConfig({ RENDER_TIMEOUT_MS: 10 }),
    );

    expect(uploads).toHaveLength(0);
    const failed = updates.find((update) => update.payload.status === "failed");
    expect(failed).toBeDefined();
    expect(String(failed?.payload.error)).toMatch(/timed out/);
    expect(updates.some((update) => update.payload.status === "done")).toBe(false);
  }, 30_000);

  it("honors production-run cancellation when production_run_id is present", async () => {
    const { db, updates, uploads } = createFakeDb({ productionRunStatus: "canceled" });
    await processJob(
      db,
      inspectJob({
        id: "job-studio-inspect-cancel",
        scene_html: NEVER_READY_SCENE,
        production_run_id: "run-canceled",
      }),
      testConfig(),
    );

    expect(uploads).toHaveLength(0);
    const failed = updates.find((update) => update.payload.status === "failed");
    expect(failed).toBeDefined();
    expect(failed?.payload.error).toBe("Canceled because the production run was canceled.");
    expect(updates.some((update) => update.payload.status === "done")).toBe(false);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Wave 1.3 regression: visible nowrap text clipped by the viewport must be
// detected even though its block element box is inside the viewport.
// ---------------------------------------------------------------------------
describe("wave 1.3 text-ink clipping regression", () => {
  const scene = `<!doctype html>
<html><head><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0b1220}
canvas{position:absolute;inset:0;width:320px;height:180px}
h1{position:absolute;left:0;right:0;top:64px;margin:0;text-align:center;white-space:nowrap;font:700 48px sans-serif;color:#fff;overflow:visible}
</style></head><body>
<canvas id="c" width="320" height="180"></canvas>
<h1>1.01^365  37.8 Better</h1>
<script>
var c=document.getElementById('c'),x=c.getContext('2d');
function draw(frame,seconds){x.fillStyle='#0b1220';x.fillRect(0,0,320,180);x.fillStyle='#ff7a1a';x.fillRect(20+frame*4,20,40,30);}
document.addEventListener('imagineer:frame',function(e){draw(e.detail.frame,e.detail.seconds);});
draw(0,0);
window.__IMAGINEER_READY__=true;
</script></body></html>`;

  it("flags a wide nowrap heading clipped at the viewport as text_offscreen", async () => {
    if (!integrationAvailable) return;
    const result = await captureStudioInspection({
      scene: makeScene(scene),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;
    expect(diagnostics.ok).toBe(false);
    const codes = diagnostics.defects.map((defect) => defect.code);
    expect(codes).toContain("text_offscreen");
    expect(codes).not.toContain("static_animation");
    const offscreen = diagnostics.frames[0]?.textMetrics.offscreen ?? [];
    expect(offscreen.length).toBeGreaterThan(0);
    expect(offscreen[0]?.text).toContain("1.01^365");
    expect(diagnostics.frames[0]?.textMetrics.overflowCount).toBe(0);
  }, 30_000);
});

describe("wave 1.3 transient opening offscreen text", () => {
  const scene = `<!doctype html>
<html><head><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0b1220}
canvas{position:absolute;inset:0;width:320px;height:180px}
h1{position:absolute;left:20px;top:36px;margin:0;font:700 22px sans-serif;color:#fff}
p{position:absolute;left:20px;top:110px;margin:0;font:16px sans-serif;color:#9fe7ff}
</style></head><body>
<canvas id="c" width="320" height="180"></canvas>
<h1>Visible headline</h1>
<p id="sub">Entrance subtitle moves in</p>
<script>
var c=document.getElementById('c'),x=c.getContext('2d'),sub=document.getElementById('sub');
function draw(frame,seconds,progress){
  x.fillStyle='#0b1220';x.fillRect(0,0,320,180);
  x.fillStyle='#ff7a1a';x.fillRect(20+progress*200,70,60,24);
  // Off-screen (left 20 + translate 340) until ~20% then settles by 35%.
  var shift=340*Math.max(0,1-Math.max(0,progress-0.2)/0.15);
  sub.style.transform='translateX('+shift+'px)';
}
document.addEventListener('imagineer:frame',function(e){draw(e.detail.frame,e.detail.seconds,e.detail.frame/40);});
draw(0,0,0);
window.__IMAGINEER_READY__=true;
</script></body></html>`;

  it("warns instead of failing when offscreen text enters by the midpoint", async () => {
    if (!integrationAvailable) return;
    const result = await captureStudioInspection({
      scene: makeScene(scene),
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 25,
    });
    const diagnostics = result.diagnostics;
    expect(diagnostics.ok).toBe(true);
    const offscreenDefects = diagnostics.defects.filter((defect) => defect.code === "text_offscreen");
    expect(offscreenDefects.length).toBeGreaterThan(0);
    expect(offscreenDefects.every((defect) => defect.severity === "warning")).toBe(true);
    expect(diagnostics.text.offscreenCount).toBe(0);
    expect(diagnostics.text.transientOffscreenCount ?? 0).toBeGreaterThan(0);
    expect(diagnostics.frames[2]?.textMetrics.offscreenCount).toBe(0);
  }, 30_000);
});
