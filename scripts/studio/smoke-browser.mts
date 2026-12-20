#!/usr/bin/env tsx
// Browser smoke / integration harness for Browser Studio.
//
// Exercises the real document contract in headless Chromium through the
// browser-renderer's own isolated launch + page helpers (same pipeline as the
// production renderer): all 8 templates, deterministic seeking, determinism
// across repeated frames, GSAP timeline seeking, CSS/WAAPI animation seeking,
// React mount + flushSync, callback error routing, the Three.js Canvas2D
// fallback, preview (rAF) mode and 3s/12s + 1280x720 builds.
//
// Usage (from the repo root):
//   BROWSER_RENDER_SINGLE_PROCESS=1 apps/web/node_modules/.bin/tsx scripts/studio/smoke-browser.mts
//
// Env:
//   STUDIO_SMOKE_OUT            output dir for screenshots (default /tmp/studio-smoke)
//   STUDIO_CHROME / CHROMIUM_PATH  Chromium executable override
//   BROWSER_RENDER_SINGLE_PROCESS=0  disable the single-process launch (default: enabled)
//
// This file is a manual verification harness; it is not part of the vitest suite.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const renderer = await import(join(ROOT, "services/browser-renderer/src/render.ts"));
const { buildBrowserStudioHtml } = await import(
  join(ROOT, "apps/web/src/lib/browser-studio/html.ts")
);
const { BROWSER_STUDIO_TEMPLATES } = await import(
  join(ROOT, "apps/web/src/lib/browser-studio/templates.ts")
);

const OUT = process.env.STUDIO_SMOKE_OUT || "/tmp/studio-smoke";
mkdirSync(OUT, { recursive: true });

interface Result {
  check: string;
  ok: boolean;
  detail: string;
}
const results: Result[] = [];
function check(name: string, ok: boolean, detail = ""): boolean {
  results.push({ check: name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
  return ok;
}
function sha(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findChromium(): string {
  const configured = process.env.STUDIO_CHROME || process.env.CHROMIUM_PATH;
  if (configured && existsSync(configured)) return configured;
  const home = process.env.HOME || homedir();
  const direct = [
    join(
      home,
      "Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-x64/chrome-headless-shell",
    ),
    "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
  ];
  for (const candidate of direct) if (existsSync(candidate)) return candidate;
  for (const cache of [
    join(home, "Library/Caches/ms-playwright"),
    join(home, ".cache/ms-playwright"),
  ]) {
    if (!existsSync(cache)) continue;
    for (const entry of readdirSync(cache)) {
      if (!entry.startsWith("chromium_headless_shell-")) continue;
      const revisionDir = join(cache, entry);
      for (const platform of readdirSync(revisionDir)) {
        const executable = join(revisionDir, platform, "chrome-headless-shell");
        if (existsSync(executable)) return executable;
      }
    }
  }
  throw new Error("No Chromium/headless-shell found. Set STUDIO_CHROME or CHROMIUM_PATH.");
}

const chromiumPath = findChromium();
const singleProcess = process.env.BROWSER_RENDER_SINGLE_PROCESS !== "0";
console.log(`Chromium: ${chromiumPath}`);

// Each page runs in its own browser process. The bundled headless shell under
// --single-process cannot reliably reuse one browser across closed contexts
// (Playwright 1.49 + a newer shell), and production previews launch per job too.

type AnyPage = {
  evaluate: (fn: string | ((arg?: unknown) => unknown), arg?: unknown) => Promise<unknown>;
  screenshot: (opts?: { path?: string; type?: "png" }) => Promise<Buffer>;
  waitForTimeout: (ms: number) => Promise<void>;
};

async function openStudio(html: string, width: number, height: number) {
  const b = await renderer.launchIsolatedBrowser({ chromiumPath, singleProcess });
  const opened = await renderer.openScenePage(b, { html, width, height });
  const readiness = await renderer.awaitSceneReady(opened.page, {
    readyTimeoutMs: 20_000,
    strict: false,
  });
  return {
    browser: b,
    opened,
    page: opened.page as unknown as AnyPage,
    readiness,
    pageErrors: opened.pageErrors as string[],
  };
}

/** Deterministic frame dispatch, matching the production browser renderer. */
async function seek(page: AnyPage, seconds: number, fps = 30) {
  const frame = Math.round(seconds * fps);
  return (await page.evaluate(
    `(() => {
      var w = window;
      w.__IMAGINEER_FRAME__ = ${frame};
      w.__IMAGINEER_SECONDS__ = ${seconds};
      document.dispatchEvent(new CustomEvent("imagineer:frame", { detail: { frame: ${frame}, seconds: ${seconds} } }));
      return {
        error: w.__IMAGINEER_ERROR__ || null,
        progress: w.STUDIO ? w.STUDIO.progress : null,
        studioSeconds: w.STUDIO ? w.STUDIO.seconds : null,
        frame: w.__IMAGINEER_FRAME__,
        seconds: w.__IMAGINEER_SECONDS__,
      };
    })()`,
  )) as { error: string | null; progress: number | null; studioSeconds: number | null };
}

async function shot(
  page: AnyPage,
  name: string,
): Promise<{ file: string; bytes: Buffer; hash: string }> {
  const bytes = await page.screenshot({ type: "png" });
  const file = join(OUT, name + ".png");
  writeFileSync(file, bytes);
  return { file, bytes, hash: sha(bytes) };
}

function buildTemplateDoc(
  id: string,
  opts: { durationSeconds?: number; width?: number; height?: number; preview?: boolean } = {},
): { html: string; durationSeconds: number } {
  const template = BROWSER_STUDIO_TEMPLATES.find((t: { id: string }) => t.id === id);
  if (!template) throw new Error(`Unknown template ${id}`);
  const durationSeconds = opts.durationSeconds ?? template.defaultDurationSeconds;
  const files = template.build({
    title: template.defaultTitle,
    subtitle: template.defaultSubtitle,
  });
  const built = buildBrowserStudioHtml({
    files,
    spec: {
      title: template.defaultTitle,
      subtitle: template.defaultSubtitle,
      durationSeconds,
      width: opts.width ?? 1920,
      height: opts.height ?? 1080,
      fps: 30,
      packages: template.packages,
      preview: opts.preview === true,
      data: {},
    },
  });
  return { html: built.html, durationSeconds };
}

// ── 1. All 8 templates: deterministic seeking + determinism across repeats ───
console.log("\n=== Templates (deterministic mode, 1920x1080@30) ===");
const templateReport: Record<string, unknown> = {};
for (const template of BROWSER_STUDIO_TEMPLATES as Array<{
  id: string;
  defaultDurationSeconds: number;
  defaultTitle: string;
  defaultSubtitle: string;
  packages: string[];
}>) {
  const id = template.id;
  const D = template.defaultDurationSeconds;
  const { html } = buildTemplateDoc(id);
  writeFileSync(join(OUT, `${id}.html`), html);
  const { opened, page, readiness, browser: brw } = await openStudio(html, 1920, 1080);
  check(
    `${id}: ready without runtime error`,
    readiness.ready === true && readiness.runtimeError === null,
    String(readiness.runtimeError ?? ""),
  );
  check(
    `${id}: __IMAGINEER_READY__ true`,
    (await page.evaluate("window.__IMAGINEER_READY__ === true")) === true,
  );

  const r0 = await seek(page, 0);
  await wait(25);
  const s0 = await shot(page, `${id}-t0`);
  const mid = D * 0.35;
  const r1 = await seek(page, mid);
  await wait(25);
  const s1 = await shot(page, `${id}-t35`);
  // Same frame again after real wall time passes: must be pixel-identical.
  await wait(180);
  const r1b = await seek(page, mid);
  await wait(25);
  const s1b = await shot(page, `${id}-t35-repeat`);
  const endSeconds = (Math.round(D * 30) - 1) / 30;
  const r2 = await seek(page, endSeconds);
  await wait(25);
  const s2 = await shot(page, `${id}-end`);

  check(
    `${id}: no runtime error across frames`,
    !r0.error && !r1.error && !r1b.error && !r2.error,
    String(r1.error ?? r2.error ?? ""),
  );
  check(
    `${id}: STUDIO.progress tracks the frame`,
    Math.abs(Number(r1.progress) - 0.35) < 1e-6,
    `p=${r1.progress}`,
  );
  check(
    `${id}: frame 0 / 35% / end all produce real pixels`,
    s0.bytes.length > 15_000 && s1.bytes.length > 15_000 && s2.bytes.length > 15_000,
    `${s0.bytes.length}/${s1.bytes.length}/${s2.bytes.length} bytes`,
  );
  check(
    `${id}: repeated 35% frame is pixel-deterministic`,
    s1.hash === s1b.hash,
    `${s1.hash.slice(0, 12)} vs ${s1b.hash.slice(0, 12)}`,
  );
  check(`${id}: frames actually differ over time`, s0.hash !== s1.hash && s1.hash !== s2.hash);

  let extra: Record<string, unknown> = {};
  if (id === "kinetic-typography") {
    const info = (await page.evaluate(
      `(() => {
        var tl = window.__timelines && window.__timelines.main;
        return { hasTimeline: !!(tl && typeof tl.time === "function"), time: tl && typeof tl.time === "function" ? tl.time() : null, keys: window.__timelines ? Object.keys(window.__timelines) : [] };
      })()`,
    )) as { hasTimeline: boolean; time: number | null; keys: string[] };
    check(
      `${id}: GSAP timeline registered and seeked to scene time`,
      info.hasTimeline && Math.abs(Number(info.time) - endSeconds) < 0.02,
      `time=${info.time} at ${endSeconds}s, keys=${info.keys.join(",")}`,
    );
    extra.gsap = info;
  }
  if (id === "cinematic") {
    // CSS keyframe star animations must be paused and pinned to seconds*1000.
    await seek(page, mid);
    await wait(150);
    const anims = (await page.evaluate(
      `document.getAnimations().map(function (a) { return { time: a.currentTime, state: a.playState }; })`,
    )) as Array<{ time: number | null; state: string }>;
    const pinned =
      anims.length > 0 &&
      anims.every((a) => a.state === "paused" && Math.abs(Number(a.time) - mid * 1000) < 1);
    check(
      `${id}: all CSS animations paused and seeked to ${mid}s`,
      pinned,
      `${anims.length} animations, sample=${JSON.stringify(anims[0])}`,
    );
    extra.animations = { count: anims.length, sample: anims[0] };
  }
  if (id === "three-scene") {
    const mode = (await page.evaluate(
      "window.__STUDIO_RENDER_MODE__ || window.__IMAGINEER_RENDER_MODE__ || null",
    )) as string | null;
    check(
      `${id}: reports a render mode (WebGL or Canvas2D fallback)`,
      mode === "webgl" || mode === "canvas2d-fallback",
      String(mode),
    );
    // On SwiftShader WebGL is expected where available; record what this host did.
    extra.renderMode = mode;
  }
  templateReport[id] = {
    durationSeconds: D,
    sizes: { t0: s0.bytes.length, t35: s1.bytes.length, end: s2.bytes.length },
    determinism: s1.hash === s1b.hash,
    hashes: { t0: s0.hash, t35: s1.hash, end: s2.hash },
    ...extra,
  };
  // no page errors
  const pageErrors = opened.pageErrors as string[];
  check(
    `${id}: no page/console errors`,
    pageErrors.length === 0,
    pageErrors.slice(0, 2).join(" | "),
  );
  await brw.close();
}

// ── 2. Three.js Canvas2D fallback when WebGL is unavailable ──────────────────
console.log("\n=== Three.js fallback ===");
{
  const { html, durationSeconds } = buildTemplateDoc("three-scene");
  const withoutThree = html.replace(
    /<script data-studio="package-three">[\s\S]*?<\/script>/,
    '<script data-studio="package-three">window.THREE = undefined;</script>',
  );
  const { opened, page, readiness, browser: brw } = await openStudio(withoutThree, 1920, 1080);
  check(
    "three fallback: ready without runtime error",
    readiness.ready === true && readiness.runtimeError === null,
    String(readiness.runtimeError ?? ""),
  );
  const mode = (await page.evaluate("window.__STUDIO_RENDER_MODE__ || null")) as string | null;
  check("three fallback: selects canvas2d-fallback", mode === "canvas2d-fallback", String(mode));
  const r = await seek(page, durationSeconds * 0.35);
  await wait(30);
  const s = await shot(page, "three-scene-fallback-t35");
  check(
    "three fallback: renders pixels",
    !r.error && s.bytes.length > 30_000,
    `${s.bytes.length} bytes, error=${r.error ?? "none"}`,
  );
  check(
    "three fallback: no page errors",
    (opened.pageErrors as string[]).length === 0,
    (opened.pageErrors as string[]).slice(0, 2).join(" | "),
  );
  await brw.close();
}

// ── 3. React + ReactDOM runtime: hooks, createRoot and flushSync ─────────────
console.log("\n=== React runtime ===");
{
  const files = {
    html: '<div id="root"></div>',
    css: "#root{font:600 42px sans-serif;color:#123;padding:30px}",
    js: `
      (function () {
        var S = window.STUDIO;
        var setN = null;
        window.__REACT_FRAMES__ = 0;
        function App() {
          var st = React.useState(0);
          setN = st[1];
          return React.createElement("div", { id: "app" }, "react frame " + st[0]);
        }
        var root = ReactDOM.createRoot(document.getElementById("root"));
        ReactDOM.flushSync(function () { root.render(React.createElement(App)); });
        S.onFrame(function (seconds, progress) {
          window.__REACT_FRAMES__++;
          if (setN) ReactDOM.flushSync(function () { setN(Math.round(progress * 100)); });
        });
      })();
    `,
  };
  const built = buildBrowserStudioHtml({
    files,
    spec: {
      title: "React Runtime Test",
      subtitle: "hooks + flushSync",
      durationSeconds: 4,
      width: 640,
      height: 360,
      fps: 30,
      packages: ["react"],
      preview: false,
      data: {},
    },
  });
  writeFileSync(join(OUT, "react-runtime.html"), built.html);
  const { opened, page, readiness, browser: brw } = await openStudio(built.html, 640, 360);
  check(
    "react: ready without runtime error",
    readiness.ready === true && readiness.runtimeError === null,
    String(readiness.runtimeError ?? ""),
  );
  const api = (await page.evaluate(
    `(() => ({ react: typeof window.React, hooks: typeof window.React.useState, dom: typeof window.ReactDOM, createRoot: typeof window.ReactDOM.createRoot, flushSync: typeof window.ReactDOM.flushSync }))()`,
  )) as Record<string, string>;
  check(
    "react: window.React + window.ReactDOM.createRoot/flushSync are exposed",
    api.react === "object" &&
      api.hooks === "function" &&
      api.dom === "object" &&
      api.createRoot === "function" &&
      api.flushSync === "function",
    JSON.stringify(api),
  );
  const before = (await page.evaluate(
    "document.getElementById('app') && document.getElementById('app').textContent",
  )) as string;
  check(
    "react: component mounted synchronously via flushSync",
    before === "react frame 0",
    String(before),
  );
  const r = await seek(page, 1.4); // 35% of 4s
  await wait(25);
  const text = (await page.evaluate(
    "document.getElementById('app') && document.getElementById('app').textContent",
  )) as string;
  check(
    "react: state update during frame seek renders synchronously",
    text === "react frame 35",
    `text="${text}", frames=${await page.evaluate("window.__REACT_FRAMES__")}`,
  );
  const s = await shot(page, "react-runtime-t35");
  check(
    "react: screenshot captured without errors",
    !r.error && s.bytes.length > 500,
    `${s.bytes.length} bytes`,
  );
  check(
    "react: no page errors",
    (opened.pageErrors as string[]).length === 0,
    (opened.pageErrors as string[]).slice(0, 2).join(" | "),
  );
  await brw.close();
}

// ── 4. Callback exceptions route to __IMAGINEER_ERROR__ ──────────────────────
console.log("\n=== Error routing ===");
{
  const built = buildBrowserStudioHtml({
    files: {
      html: "<div id='err'>x</div>",
      css: "",
      js: 'window.STUDIO.onFrame(function () { throw new Error("studio-boom-callback"); });',
    },
    spec: {
      title: "Error Test",
      durationSeconds: 2,
      width: 320,
      height: 180,
      fps: 30,
      packages: [],
      preview: false,
      data: {},
    },
  });
  const { opened, page, readiness, browser: brw } = await openStudio(built.html, 320, 180);
  const err = (await page.evaluate("window.__IMAGINEER_ERROR__ || null")) as string | null;
  check(
    "errors: onFrame callback exception is routed to __IMAGINEER_ERROR__",
    typeof err === "string" && err.includes("studio-boom-callback"),
    String(err).slice(0, 90),
  );
  check(
    "errors: readiness handshake still completes (ready true) with error recorded",
    readiness.ready === true,
    `ready=${readiness.ready}`,
  );
  check(
    "errors: runtime error available in readiness",
    typeof readiness.runtimeError === "string" &&
      readiness.runtimeError.includes("studio-boom-callback"),
    String(readiness.runtimeError).slice(0, 80),
  );
  await brw.close();
}

// ── 5. CSS animation seeking (paused, deterministic, time-accurate) ──────────
console.log("\n=== CSS animation seeking ===");
{
  const files = {
    html: '<div id="box"></div>',
    css: "html,body{background:#111}#box{width:100px;height:100px;background:#f60;animation:cn-slide 4s linear both}@keyframes cn-slide{from{transform:translateX(0px)}to{transform:translateX(600px)}}",
    js: "/* no JS needed: the runtime stylesheet animations */",
  };
  const built = buildBrowserStudioHtml({
    files,
    spec: {
      title: "CSS Seek Test",
      durationSeconds: 4,
      width: 640,
      height: 360,
      fps: 30,
      packages: [],
      preview: false,
      data: {},
    },
  });
  const { opened, page, readiness, browser: brw } = await openStudio(built.html, 640, 360);
  check(
    "css: ready without runtime error",
    readiness.ready === true && readiness.runtimeError === null,
    String(readiness.runtimeError ?? ""),
  );
  const samples: Array<{ t: number; tx: number; time: number | null; state: string }> = [];
  for (const t of [0, 0.5, 1, 2, 3, 2.5, 4]) {
    await seek(page, t);
    await wait(20);
    const info = (await page.evaluate(
      `(() => {
        var el = document.getElementById("box");
        var m = new DOMMatrixReadOnly(getComputedStyle(el).transform === "none" ? "matrix(1,0,0,1,0,0)" : getComputedStyle(el).transform);
        var a = document.getAnimations()[0];
        return { tx: m.m41, time: a ? a.currentTime : null, state: a ? a.playState : "none", count: document.getAnimations().length };
      })()`,
    )) as { tx: number; time: number | null; state: string; count: number };
    samples.push({ t, tx: info.tx, time: info.time, state: info.state });
    check(
      `css: transform at t=${t}s equals ${(t / 4) * 600}px`,
      Math.abs(info.tx - (t / 4) * 600) < 0.01,
      `tx=${info.tx}, state=${info.state}, currentTime=${info.time}`,
    );
  }
  // Wall time must not move a paused, seeked CSS animation.
  await seek(page, 2.5);
  await wait(200);
  const afterWait = (await page.evaluate(
    `(() => { var a = document.getAnimations()[0]; var el = document.getElementById("box"); var m = new DOMMatrixReadOnly(getComputedStyle(el).transform === "none" ? "matrix(1,0,0,1,0,0)" : getComputedStyle(el).transform); return { tx: m.m41, time: a ? a.currentTime : null, state: a ? a.playState : "none" }; })()`,
  )) as { tx: number; time: number | null; state: string };
  check(
    "css: animation stays pinned while wall time passes",
    Math.abs(afterWait.tx - 375) < 0.01 && afterWait.state === "paused",
    `tx=${afterWait.tx}, state=${afterWait.state}, currentTime=${afterWait.time}`,
  );
  check(
    "css: no page errors",
    (opened.pageErrors as string[]).length === 0,
    (opened.pageErrors as string[]).slice(0, 2).join(" | "),
  );
  await brw.close();
}

// ── 6. Preview (rAF) mode: wall-clock loop, no errors ────────────────────────
console.log("\n=== Preview mode (rAF) ===");
for (const id of ["stick-figure", "kinetic-typography", "cinematic", "three-scene"]) {
  const { html, durationSeconds } = buildTemplateDoc(id, { preview: true });
  const { opened, page, readiness, browser: brw } = await openStudio(html, 1920, 1080);
  check(
    `${id} (preview): ready without runtime error`,
    readiness.ready === true && readiness.runtimeError === null,
    String(readiness.runtimeError ?? ""),
  );
  const a = (await page.evaluate(
    "({ seconds: window.STUDIO.seconds, progress: window.STUDIO.progress })",
  )) as { seconds: number; progress: number };
  // Heavy scenes (cinematic's blurred/perspective layers) can run at a few software-rasterised
  // rAF ticks per second in headless Chromium; poll until the wall-clock loop advances.
  let b = { seconds: a.seconds, progress: a.progress, error: null as string | null };
  let waited = 0;
  while (waited < 3500) {
    await wait(250);
    waited += 250;
    b = (await page.evaluate(
      "({ seconds: window.STUDIO.seconds, progress: window.STUDIO.progress, error: window.__IMAGINEER_ERROR__ || null })",
    )) as typeof b;
    if (b.seconds > a.seconds) break;
  }
  check(
    `${id} (preview): rAF loop advances STUDIO.seconds`,
    b.seconds > a.seconds && b.progress >= 0 && b.progress <= 1,
    `${a.seconds.toFixed(3)}s -> ${b.seconds.toFixed(3)}s after ${waited}ms (D=${durationSeconds})`,
  );
  let previewExtra = "";
  if (id === "kinetic-typography") {
    const tlTime = (await page.evaluate(
      "window.__timelines && window.__timelines.main ? window.__timelines.main.time() : -1",
    )) as number;
    check(
      "kinetic-typography (preview): GSAP timeline advances with the rAF clock",
      tlTime > 0.2,
      `tl.time=${tlTime.toFixed(3)}s`,
    );
    previewExtra = `tl=${tlTime.toFixed(2)}`;
  }
  if (id === "cinematic") {
    const anims = (await page.evaluate(
      `document.getAnimations().map(function (a) { return { time: a.currentTime, state: a.playState }; })`,
    )) as Array<{ time: number | null; state: string }>;
    const advancing =
      anims.length > 0 &&
      anims.every((x) => x.state === "paused") &&
      anims.some((x) => Math.abs(Number(x.time) - b.seconds * 1000) < 400);
    check(
      "cinematic (preview): CSS animations follow the rAF clock",
      advancing,
      `${anims.length} animations, sample time=${anims[0]?.time}`,
    );
    previewExtra = `anims=${anims.length}`;
  }
  if (id === "three-scene") {
    const mode = (await page.evaluate("window.__STUDIO_RENDER_MODE__ || null")) as string | null;
    previewExtra = `mode=${mode}`;
  }
  await shot(page, `${id}-preview`);
  check(
    `${id} (preview): no runtime/page errors`,
    b.error === null && (opened.pageErrors as string[]).length === 0,
    `${b.error ?? ""} ${(opened.pageErrors as string[]).slice(0, 2).join(" | ")} ${previewExtra}`,
  );
  await brw.close();
}

// ── 7. Alternate sizes and durations ─────────────────────────────────────────
console.log("\n=== Alternate sizes & durations ===");
for (const [id, w, h] of [
  ["infographic", 1280, 720],
  ["cinematic", 1280, 720],
  ["stick-figure", 1280, 720],
] as Array<[string, number, number]>) {
  const { html, durationSeconds } = buildTemplateDoc(id, { width: w, height: h });
  const { opened, page, readiness, browser: brw } = await openStudio(html, w, h);
  const r = await seek(page, durationSeconds * 0.35);
  await wait(25);
  const s = await shot(page, `${id}-${w}x${h}-t35`);
  check(
    `${id} @ ${w}x${h}: renders at 35%`,
    readiness.ready === true && !r.error && s.bytes.length > 15_000,
    `${s.bytes.length} bytes`,
  );
  check(
    `${id} @ ${w}x${h}: no page errors`,
    (opened.pageErrors as string[]).length === 0,
    (opened.pageErrors as string[]).slice(0, 2).join(" | "),
  );
  await brw.close();
}
for (const [id, durationSeconds] of [
  ["stick-figure", 3],
  ["kinetic-typography", 3],
  ["whiteboard", 12],
  ["cinematic", 12],
] as Array<[string, number]>) {
  const { html } = buildTemplateDoc(id, { durationSeconds });
  const { opened, page, readiness, browser: brw } = await openStudio(html, 1920, 1080);
  const r35 = await seek(page, durationSeconds * 0.35);
  await wait(20);
  const s35 = await shot(page, `${id}-${durationSeconds}s-t35`);
  const rEnd = await seek(page, (durationSeconds * 30 - 1) / 30);
  await wait(20);
  const sEnd = await shot(page, `${id}-${durationSeconds}s-end`);
  check(
    `${id} @ ${durationSeconds}s: 35% and end frames render`,
    readiness.ready === true &&
      !r35.error &&
      !rEnd.error &&
      s35.bytes.length > 15_000 &&
      sEnd.bytes.length > 15_000,
    `${s35.bytes.length}/${sEnd.bytes.length} bytes`,
  );
  check(
    `${id} @ ${durationSeconds}s: no page errors`,
    (opened.pageErrors as string[]).length === 0,
    (opened.pageErrors as string[]).slice(0, 2).join(" | "),
  );
  await brw.close();
}

// ── Report ───────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
const report = {
  chromiumPath,
  outDir: OUT,
  ranAt: new Date().toISOString(),
  checks: results.length,
  passed: results.length - failed.length,
  failed: failed.length,
  results,
  templates: templateReport,
};
writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
console.log(
  `\n${report.passed}/${report.checks} checks passed; ${report.failed} failed. Report: ${join(OUT, "report.json")}`,
);
if (failed.length) {
  console.error("Failed checks:");
  for (const f of failed) console.error(` - ${f.check}: ${f.detail}`);
  process.exit(1);
}
