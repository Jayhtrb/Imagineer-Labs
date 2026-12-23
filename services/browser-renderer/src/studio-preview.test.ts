import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Config } from "./config";
import { captureStudioPreview } from "./preview";
import { BROWSER_RENDERS_BUCKET, processJob, type ClaimedJob } from "./worker";

/**
 * Browser/ffmpeg integration tests for the Wave 1.2 Studio preview.
 * Skipped automatically when ffmpeg or a Playwright Chromium build is not
 * available on the machine (e.g. a unit-only CI runner).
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

const CANVAS_SCENE = `<!doctype html>
<html><body style="margin:0;background:#000">
<canvas id="stage" width="320" height="180" style="display:block;width:320px;height:180px"></canvas>
<div id="label" style="position:absolute;left:8px;bottom:8px;color:#fff;font:12px monospace"></div>
<script>
window.__IMAGINEER_READY__ = false;
var canvas = document.getElementById("stage");
var ctx = canvas.getContext("2d");
var label = document.getElementById("label");
function draw(frame, seconds) {
  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, 320, 180);
  ctx.fillStyle = "#ff7a1a";
  ctx.fillRect(24 + frame * 5, 36, 120, 90);
  ctx.fillStyle = "#4de1ff";
  ctx.fillRect(180, Math.round(seconds * 40), 110, 60);
  label.textContent = "canvas2d frame " + frame + " global " + window.__IMAGINEER_FRAME__ + " seconds " + seconds.toFixed(2);
}
function start() {
  document.addEventListener("imagineer:frame", function (event) {
    draw(event.detail.frame, event.detail.seconds);
  });
  draw(0, 0);
  window.__IMAGINEER_READY__ = true;
}
setTimeout(start, 25);
</script></body></html>`;

const WEBGL_SCENE = `<!doctype html>
<html><body style="margin:0;background:#000">
<canvas id="gl" width="320" height="180" style="display:block;width:320px;height:180px"></canvas>
<div id="info" style="position:absolute;left:6px;top:6px;color:#fff;font:10px monospace"></div>
<script>
window.__IMAGINEER_READY__ = false;
var canvas = document.getElementById("gl");
var gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
if (!gl) {
  window.__IMAGINEER_ERROR__ = "WebGL context unavailable";
} else {
  var dbg = gl.getExtension("WEBGL_debug_renderer_info");
  document.getElementById("info").textContent =
    "webgl " + gl.getParameter(gl.VERSION) + " renderer " +
    (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  function draw(angle) {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.04, 0.05, 0.1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    var vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, "attribute vec2 p; uniform float a; void main(){ float c=cos(a); float s=sin(a); gl_Position=vec4(c*p.x - s*p.y, s*p.x + c*p.y, 0.0, 1.0); }");
    gl.compileShader(vs);
    var fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, "precision mediump float; void main(){ gl_FragColor = vec4(1.0, 0.45, 0.12, 1.0); }");
    gl.compileShader(fs);
    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.useProgram(program);
    var buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.7, -0.7, 0.7, -0.7, 0.0, 0.75]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(program, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1f(gl.getUniformLocation(program, "a"), angle);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.finish();
  }
  draw(0);
  document.addEventListener("imagineer:frame", function (event) {
    draw(event.detail.seconds * 1.5);
  });
  setTimeout(function () { window.__IMAGINEER_READY__ = true; }, 20);
}
</script></body></html>`;

const BROKEN_SCENE = `<!doctype html>
<html><body style="margin:0;background:#101820;color:#fff;font-family:Helvetica">
<h1 style="color:#ff7a1a">Broken scene</h1><p>runtime error diagnostics test</p>
<script>
window.__IMAGINEER_READY__ = false;
setTimeout(function () {
  console.error("console boom");
  setTimeout(function () {
    window.__IMAGINEER_ERROR__ = "template failed: boom";
    throw new Error("page boom");
  }, 5);
}, 10);
</script></body></html>`;

const BLANK_SCENE = `<!doctype html>
<html><body style="margin:0;background:#ffffff"></body></html>`;

const NEVER_READY_SCENE = `<!doctype html>
<html><body style="margin:0;background:#000;color:#ff7a1a;font:28px Helvetica">
<div style="padding:24px">never ready</div>
<script>window.__IMAGINEER_READY__ = false;</script></html>`;

const describeIntegration = describe.skipIf(!integrationAvailable);

describeIntegration("captureStudioPreview (Chromium + ffmpeg integration)", () => {
  it("renders a Canvas2D Studio scene at the 35% frame after the readiness handshake", async () => {
    const result = await captureStudioPreview({
      scene: { html: CANVAS_SCENE, width: 320, height: 180, fps: 30, durationInFrames: 40 },
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 5000,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(true);
    expect(diagnostics.nonBlank).toBe(true);
    expect(diagnostics.previewFrame).toBe(14);
    expect(diagnostics.width).toBe(320);
    expect(diagnostics.height).toBe(180);
    expect(diagnostics.fps).toBe(30);
    expect(diagnostics.durationInFrames).toBe(40);
    expect(diagnostics.bytes).toBe(result.png.length);
    expect(diagnostics.pageErrors).toEqual([]);
    expect(diagnostics.runtimeError).toBeNull();
    expect(diagnostics.analysisError).toBeNull();
    expect(diagnostics.meanLuma).toBeTypeOf("number");
    expect(diagnostics.lumaStdDev).toBeGreaterThanOrEqual(4);

    // Canvas diagnostics: one sized canvas, no zero-sized canvas.
    expect(diagnostics.canvasCount).toBe(1);
    expect(diagnostics.canvases).toEqual([
      { width: 320, height: 180, clientWidth: 320, clientHeight: 180, sized: true },
    ]);
    expect(diagnostics.zeroSizedCanvasCount).toBe(0);
    expect(diagnostics.elementCount).toBeGreaterThan(0);

    // The page only installs its frame listener once ready, so the label
    // proves both the readiness wait and the deterministic frame seek.
    expect(diagnostics.domText).toContain("canvas2d frame 14");
    expect(diagnostics.domText).toContain("global 14");
    expect(diagnostics.domText).toContain("seconds 0.47");

    // Real PNG at the requested viewport size.
    expect(result.png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(result.png.readUInt32BE(16)).toBe(320);
    expect(result.png.readUInt32BE(20)).toBe(180);
  }, 30_000);

  it("renders a WebGL triangle (Three.js-compatible path) to a non-blank frame", async () => {
    const result = await captureStudioPreview({
      scene: { html: WEBGL_SCENE, width: 320, height: 180, fps: 30, durationInFrames: 40 },
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 5000,
    });
    const diagnostics = result.diagnostics;

    // If SwiftShader were unavailable the scene would set __IMAGINEER_ERROR__
    // ("WebGL context unavailable") and these assertions would fail loudly.
    expect(diagnostics.runtimeError).toBeNull();
    expect(diagnostics.pageErrors).toEqual([]);
    expect(diagnostics.ok).toBe(true);
    expect(diagnostics.nonBlank).toBe(true);
    expect(diagnostics.meanLuma).toBeGreaterThan(0);
    expect(diagnostics.domText).toMatch(/webgl/i);
    expect(diagnostics.canvasCount).toBe(1);
    expect(diagnostics.canvases[0]?.sized).toBe(true);
    expect(result.png.length).toBe(diagnostics.bytes);
  }, 30_000);

  it("returns a screenshot and diagnostics for a broken scene instead of failing", async () => {
    const result = await captureStudioPreview({
      scene: { html: BROKEN_SCENE, width: 320, height: 180, fps: 24, durationInFrames: 48 },
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
      settleMs: 250,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    expect(diagnostics.nonBlank).toBe(true);
    expect(diagnostics.runtimeError).toBe("template failed: boom");
    expect(diagnostics.pageErrors).toContain("console boom");
    expect(diagnostics.pageErrors.some((message) => message.includes("page boom"))).toBe(true);
    expect(diagnostics.domText).toContain("Broken scene");
    expect(diagnostics.analysisError).toBeNull();
    expect(result.png.length).toBe(diagnostics.bytes);
    expect(result.png.length).toBeGreaterThan(0);
  }, 30_000);

  it("detects a blank screenshot and sets ok=false", async () => {
    const result = await captureStudioPreview({
      scene: { html: BLANK_SCENE, width: 320, height: 180, fps: 30, durationInFrames: 30 },
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 3000,
    });
    const diagnostics = result.diagnostics;

    expect(diagnostics.ok).toBe(false);
    expect(diagnostics.nonBlank).toBe(false);
    expect(diagnostics.meanLuma).toBe(255);
    expect(diagnostics.lumaStdDev).toBe(0);
    expect(diagnostics.pageErrors).toEqual([]);
    expect(diagnostics.runtimeError).toBeNull();
    expect(diagnostics.analysisError).toBeNull();
    expect(diagnostics.previewFrame).toBe(11);
    expect(diagnostics.bytes).toBe(result.png.length);
    expect(diagnostics.bytes).toBeGreaterThan(0);
  }, 30_000);

  it("applies readyTimeoutMs and reports a readiness timeout without failing the job", async () => {
    const started = performance.now();
    const result = await captureStudioPreview({
      scene: { html: NEVER_READY_SCENE, width: 320, height: 180, fps: 30, durationInFrames: 30 },
      chromiumPath: CHROMIUM,
      ffmpegPath: FFMPEG,
      readyTimeoutMs: 300,
      settleMs: 50,
    });
    const elapsedMs = performance.now() - started;
    const diagnostics = result.diagnostics;

    // Regression guard: a mis-wired Playwright timeout used to wait 30s.
    expect(elapsedMs).toBeLessThan(6000);
    expect(diagnostics.runtimeError).toBe("Scene did not become ready within 300ms.");
    expect(diagnostics.ok).toBe(false);
    expect(diagnostics.nonBlank).toBe(true); // the visible DOM text is captured
    expect(result.png.length).toBe(diagnostics.bytes);
  }, 30_000);
});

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

function previewJob(overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    id: "job-studio-preview-1",
    workspace_id: "ws-test",
    scene_html: CANVAS_SCENE,
    width: 320,
    height: 180,
    fps: 30,
    duration_in_frames: 40,
    engine: "studio_preview",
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

describeIntegration("processJob for studio_preview (worker integration)", () => {
  it("uploads the PNG, records diagnostics in media_probe and marks the job done", async () => {
    const { db, updates, uploads } = createFakeDb();
    await processJob(db, previewJob(), testConfig());

    expect(uploads).toHaveLength(1);
    const upload = uploads[0];
    if (!upload) throw new Error("expected one storage upload");
    expect(upload.bucket).toBe(BROWSER_RENDERS_BUCKET);
    expect(upload.path).toBe("ws-test/job-studio-preview-1.png");
    expect(upload.options).toEqual({ contentType: "image/png", upsert: true });
    expect(upload.body.subarray(1, 4).toString()).toBe("PNG");

    const done = updates.find((update) => update.payload.status === "done");
    expect(done).toBeDefined();
    expect(done?.table).toBe("browser_render_jobs");
    expect(done?.payload.storage_path).toBe("ws-test/job-studio-preview-1.png");
    expect(done?.payload.progress).toBe(1);
    expect(done?.payload.error).toBeNull();
    expect(typeof done?.payload.finished_at).toBe("string");

    const probe = done?.payload.media_probe as Record<string, unknown>;
    expect(probe.kind).toBe("studio_preview");
    expect(probe.ok).toBe(true);
    expect(probe.nonBlank).toBe(true);
    expect(probe.previewFrame).toBe(14);
    expect(probe.width).toBe(320);
    expect(probe.height).toBe(180);
    expect(probe.fps).toBe(30);
    expect(probe.durationInFrames).toBe(40);
    expect(probe.bytes).toBe(upload.body.length);
    expect(probe.canvasCount).toBe(1);
    expect(Array.isArray(probe.pageErrors)).toBe(true);
    expect(probe.runtimeError).toBeNull();
    // The PNG bytes belong in storage, not in the media_probe JSON column.
    expect(probe.png).toBeUndefined();

    expect(updates.some((update) => update.payload.status === "failed")).toBe(false);
  }, 30_000);

  it("marks the job failed and uploads nothing when RENDER_TIMEOUT_MS elapses", async () => {
    const { db, updates, uploads } = createFakeDb();
    await processJob(
      db,
      previewJob({ id: "job-studio-preview-timeout", scene_html: NEVER_READY_SCENE }),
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
      previewJob({
        id: "job-studio-preview-cancel",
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
