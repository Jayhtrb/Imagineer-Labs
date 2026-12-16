/**
 * Browser Studio in-page runtime.
 *
 * `STUDIO_RUNTIME_JS` is injected verbatim after `window.__STUDIO_SPEC__` and
 * before any user code. It owns the frame clock for both modes:
 *
 *  - deterministic (`spec.preview` !== true): `__STUDIO_START__` renders t=0 and
 *    every `imagineer:frame` CustomEvent re-seeks GSAP timelines, CSS/WAAPI
 *    animations and `STUDIO.onFrame` callbacks to the event's `seconds`.
 *  - live preview (`spec.preview` === true): a requestAnimationFrame loop maps
 *    wall-clock time modulo duration through the same seeking pipeline.
 *
 * This module is intentionally dependency-free (safe for Vitest / client code).
 */
export const STUDIO_RUNTIME_JS = String.raw`(function () {
  "use strict";

  var root = window;
  root.__IMAGINEER_READY__ = false;

  var rawSpec = root.__STUDIO_SPEC__;
  if (!rawSpec || typeof rawSpec !== "object") rawSpec = {};

  function finiteOr(value, fallback) {
    var n = Number(value);
    return isFinite(n) ? n : fallback;
  }
  function positiveOr(value, fallback) {
    var n = finiteOr(value, fallback);
    return n > 0 ? n : fallback;
  }

  var duration = positiveOr(rawSpec.durationSeconds, 6);
  var fps = positiveOr(rawSpec.fps, 30);
  var width = positiveOr(rawSpec.width, 1920);
  var height = positiveOr(rawSpec.height, 1080);
  var preview = rawSpec.preview === true;
  var data = rawSpec.data && typeof rawSpec.data === "object" && !Array.isArray(rawSpec.data) ? rawSpec.data : {};

  var spec = {
    title: typeof rawSpec.title === "string" ? rawSpec.title : "",
    subtitle: typeof rawSpec.subtitle === "string" ? rawSpec.subtitle : "",
    durationSeconds: duration,
    width: width,
    height: height,
    fps: fps,
    packages: Array.isArray(rawSpec.packages) ? rawSpec.packages.slice() : [],
    preview: preview,
    data: data
  };
  root.__STUDIO_SPEC__ = spec;

  var mode = preview ? "preview" : "deterministic";
  var callbacks = [];
  var started = false;
  var currentSeconds = 0;
  var currentProgress = 0;
  var previewStart = 0;
  var previewOffset = 0;
  var previewHandle = 0;
  var guardHandle = 0;

  function nowMs() {
    var perf = root.performance;
    if (perf && typeof perf.now === "function") return perf.now();
    return Date.now();
  }

  // Record the first runtime failure. The renderer fails the job as soon as
  // window.__IMAGINEER_ERROR__ is a non-empty string.
  function reportError(err) {
    var message = String((err && err.stack) || err);
    if (!root.__IMAGINEER_ERROR__) root.__IMAGINEER_ERROR__ = message;
  }

  // ── GSAP ────────────────────────────────────────────────────────────────
  // Scenes register paused timelines on window.__timelines (object or array).
  // We seek each one to the absolute scene time. seek() suppresses callbacks by
  // default, so repeated seeking is side-effect free.
  function seekGsap(seconds) {
    var timelines = root.__timelines;
    if (!timelines || typeof timelines !== "object") return;
    var keys;
    try {
      keys = Object.keys(timelines);
    } catch (err) {
      return;
    }
    for (var i = 0; i < keys.length; i++) {
      var timeline = timelines[keys[i]];
      if (!timeline || typeof timeline.seek !== "function") continue;
      try {
        timeline.seek(seconds);
      } catch (err) {
        reportError(err);
      }
    }
  }

  // ── CSS animations / WAAPI ──────────────────────────────────────────────
  // Pause every document animation and pin it to the scene time. Paused
  // animations stay in getAnimations(), so re-running this each frame also
  // anchors animations that were created after page load (e.g. by callbacks
  // toggling classes or inserting elements).
  function seekCss(seconds) {
    if (typeof document === "undefined" || typeof document.getAnimations !== "function") return;
    var list;
    try {
      list = document.getAnimations();
    } catch (err) {
      return;
    }
    if (!list || !list.length) return;
    var time = seconds * 1000;
    for (var i = 0; i < list.length; i++) {
      var animation = list[i];
      if (!animation) continue;
      try {
        if (typeof animation.pause === "function" && animation.playState !== "paused") animation.pause();
        animation.currentTime = time;
      } catch (err) {
        // Unresolved / non-seekable animations are left untouched.
      }
    }
  }

  // ── STUDIO.onFrame callbacks ────────────────────────────────────────────
  function invokeCallbacks(seconds, progress) {
    var list = callbacks.slice();
    for (var i = 0; i < list.length; i++) {
      try {
        list[i](seconds, progress);
      } catch (err) {
        reportError(err);
      }
    }
  }

  function onFrame(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("STUDIO.onFrame(callback) expects a function.");
    }
    callbacks.push(callback);
    if (started) {
      try {
        callback(currentSeconds, currentProgress);
      } catch (err) {
        reportError(err);
      }
    }
    return function off() {
      var index = callbacks.indexOf(callback);
      if (index >= 0) callbacks.splice(index, 1);
    };
  }

  // The single clock application used by both modes, seek() and frame events.
  function applyTime(seconds) {
    var s = Number(seconds);
    if (!isFinite(s) || s < 0) s = 0;
    currentSeconds = s;
    currentProgress = duration > 0 ? Math.max(0, Math.min(1, s / duration)) : 0;
    studio.seconds = s;
    studio.progress = currentProgress;
    root.__IMAGINEER_SECONDS__ = s;
    seekGsap(s);
    seekCss(s);
    invokeCallbacks(s, currentProgress);
    // Callbacks may have inserted elements or changed classes; re-seek so any
    // CSS animation created by that DOM change starts at the same scene time.
    seekCss(s);
  }

  function seek(seconds) {
    var s = Number(seconds);
    if (!isFinite(s) || s < 0) s = 0;
    if (mode === "preview") {
      previewOffset = s;
      previewStart = nowMs();
    }
    applyTime(s);
    return s;
  }

  var studio = {
    spec: spec,
    title: spec.title,
    subtitle: spec.subtitle,
    data: data,
    duration: duration,
    fps: fps,
    width: width,
    height: height,
    preview: preview,
    progress: 0,
    seconds: 0,
    onFrame: onFrame,
    seek: seek
  };
  root.STUDIO = studio;

  // ── Deterministic render mode ───────────────────────────────────────────
  function onFrameEvent(event) {
    var detail = (event && event.detail) || {};
    var seconds = Number(detail.seconds);
    if (!isFinite(seconds)) {
      var frameValue = Number(detail.frame);
      seconds = isFinite(frameValue) ? frameValue / fps : 0;
    }
    if (!isFinite(seconds) || seconds < 0) seconds = 0;
    if (detail.frame !== undefined && detail.frame !== null) root.__IMAGINEER_FRAME__ = detail.frame;
    root.__IMAGINEER_SECONDS__ = seconds;
    try {
      applyTime(seconds);
    } catch (err) {
      reportError(err);
    }
  }

  // Keep animations parked at the last deterministic time between frame
  // events (screenshots, style recalculations, late-created CSS animations).
  function guardTick() {
    if (!started || mode !== "deterministic") return;
    try {
      seekGsap(currentSeconds);
    } catch (err) {
      reportError(err);
    }
    try {
      seekCss(currentSeconds);
    } catch (err) {
      // CSS seeking is best-effort and must never fail the render.
    }
    guardHandle = root.requestAnimationFrame(guardTick);
  }

  // ── Live preview mode ───────────────────────────────────────────────────
  function previewTick() {
    if (!started || mode !== "preview") return;
    var elapsed = (nowMs() - previewStart) / 1000;
    var looped = duration > 0 ? (((elapsed + previewOffset) % duration) + duration) % duration : 0;
    try {
      applyTime(looped);
    } catch (err) {
      reportError(err);
    }
    previewHandle = root.requestAnimationFrame(previewTick);
  }

  // ── Boot ────────────────────────────────────────────────────────────────
  function start() {
    if (started) return;
    started = true;
    try {
      root.__IMAGINEER_FRAME__ = 0;
      applyTime(0);
    } catch (err) {
      reportError(err);
    }
    if (mode === "deterministic") {
      try {
        document.addEventListener("imagineer:frame", onFrameEvent);
      } catch (err) {
        reportError(err);
      }
      // getAnimations() can be empty before the first style/layout pass; park
      // t=0 synchronously and keep anchoring via rAF until the last frame.
      seekCss(0);
      if (typeof root.requestAnimationFrame === "function") {
        guardHandle = root.requestAnimationFrame(guardTick);
      }
    } else {
      previewStart = nowMs();
      previewOffset = 0;
      if (typeof root.requestAnimationFrame === "function") {
        previewHandle = root.requestAnimationFrame(previewTick);
      }
    }
  }

  root.__STUDIO_START__ = start;
  root.__STUDIO_RUNTIME_VERSION__ = "1.0.0";
})();`;

/**
 * Prompt documentation for AI scene generation. Injected into the Browser
 * Studio agent's system prompt. Keep it concise and contract-accurate.
 */
export const STUDIO_PROMPT_DOCS = `STUDIO RUNTIME DETAILS (authoritative):
- window.STUDIO = { spec, title, subtitle, data, duration, fps, width, height, preview, progress, seconds, onFrame(cb), seek(seconds) }. spec = { title, subtitle, durationSeconds, width, height, fps, packages, preview, data }.
- Every frame the runtime executes, in order: seek every GSAP timeline in window.__timelines (tl.seek(seconds)); pause every CSS/WAAPI animation from document.getAnimations() and set currentTime = seconds*1000; call your STUDIO.onFrame callbacks in registration order with (seconds, progress 0..1).
- Deterministic mode renders t=0 at boot, then handles the renderer's "imagineer:frame" events ({frame, seconds}). There is no real time passing between frames: requestAnimationFrame, setTimeout, setInterval, Date.now, performance.now, Math.random, event handlers and GSAP ticker/play() must NOT drive visuals. Every visual must be a pure function of the (seconds, progress) passed to onFrame. Register onFrame at top level; it is called once per frame.
- Preview mode drives the same pipeline with requestAnimationFrame and wall-clock time modulo duration, so timing matches the render.
- Exceptions thrown in onFrame set window.__IMAGINEER_ERROR__ and fail the render. Validate optional data (use defaults, clamp numbers); never throw.
- Timing: derive phases from progress (0..1) or STUDIO.duration; never hard-code a 6s scene. Duration can be 3–12s in production. Frame 0 is t=0 and the last rendered frame is at about D - 1/fps, so land the end state by ~85% and hold. The key visual and headline must already read clearly at ~35% of the duration (screenshot/inspection point).
- Content: use spec.title / spec.subtitle for text, spec.data for lists/numbers, with safe embedded defaults when fields are missing. Never assume the scene's content matches a template's sample copy.
- Layout: viewport is exactly spec.width x spec.height. Full-bleed background, safe margins >= 6%. For HTML/SVG design at 1920x1080 and scale with a centered stage: .stage { position:absolute; left:50%; top:50%; width:1920px; height:1080px; transform: translate(-50%,-50%) scale(var(--k,1)); } and set --k = Math.min(STUDIO.width/1920, STUDIO.height/1080) once in JS. For Canvas: set canvas.width = STUDIO.width, canvas.height = STUDIO.height (CSS 100vw/100vh), then ctx.setTransform(k,0,0,k,offsetX,offsetY).
- Fonts/assets: system font stacks only (e.g. "Avenir Next", "Segoe UI", "Helvetica Neue", Arial, sans-serif; Georgia, serif; ui-monospace, Menlo, monospace). Inline SVG (omit xmlns), canvas drawing, CSS gradients/shapes. No images, fonts, or assets from the network.
- Security: no external/network URLs or fetch/XHR/WebSocket/@import/import/export/require/JSX; the locked-down CSP blocks all network access. The standard SVG/XML namespace identifier passed to document.createElementNS or an inline SVG xmlns is the only URI-like string allowed; never put other URL schemes in code or assets. Comments explaining this are harmless. JS is a classic inline script. HTML is body content only (no <html>/<head>/<body>/<script src>/<link>/<iframe>). Put styles in css and code in js.
- Randomness: deterministic only (seed a small PRNG or hash the index); never Math.random() for layout or motion. Cached layout measurements (offsetWidth, getTotalLength, getBoundingClientRect) are fine once at init.
- GSAP (packages includes "gsap"): window.gsap is GSAP 3.15. Create paused timelines, register them (window.__timelines = window.__timelines || {}; window.__timelines.main = tl;), and use fromTo/set so the t=0 state is explicit. Pin the timeline length: tl.to({}, { duration: STUDIO.duration }, 0). Do not call play(), ticker, or ScrollTrigger. GSAP and onFrame may both be used, but never animate the same properties from both.
- React (packages includes "react"): window.React and window.ReactDOM ({ createRoot, flushSync, createPortal, ... }) are available. Use React.createElement (no JSX). Create the root once; inside onFrame call ReactDOM.flushSync(() => root.render(React.createElement(...))) (or wrap state updates in flushSync). No useEffect/timers for visuals.
- Three (packages includes "three"): window.THREE is Three.js r160. Create WebGLRenderer({ antialias: true }), renderer.setPixelRatio(1), renderer.setSize(STUDIO.width, STUDIO.height, false); update scene/camera as a pure function of seconds/progress inside onFrame and call renderer.render(scene, camera) there (no own rAF loop). Headless renderers may lack WebGL: probe a webgl2/webgl context or try/catch renderer creation and fall back to a Canvas2D/SVG version of the same composition instead of throwing. Procedural geometry/materials/lights only; no textures, models, or fonts from the network. Keep geometry counts modest.
- PixiJS (packages includes "pixi"): window.PIXI is PixiJS 7.4.3 (WebGL). Create one Application bound to a canvas sized STUDIO.width x STUDIO.height with autoStart:false, sharedTicker:false, backgroundAlpha:0, resolution:1, preserveDrawingBuffer:true. Build the scene once; in onFrame set transforms/tints/graphics as a pure function of seconds/progress and call app.renderer.render(app.stage) (no ticker, no rAF). Wrap creation in try/catch and fall back to Canvas2D/SVG if WebGL is unavailable.
- Anime.js (packages includes "anime"): window.anime is Anime.js 5.1.0. Create timelines with autoplay:false and seek them inside onFrame: var tl = anime.createTimeline({ autoplay: false }); tl.add(el, { x: 100, duration: 800 }, 0); then tl.seek(seconds * 1000). Never call play() or autoplay; no random motion (use seeded randomness).
- CSS animations: @keyframes are allowed; the runtime pauses and seeks all animations every frame, so do not rely on animationend events or on animations running by themselves. JS transforms from onFrame are the most predictable option.
- Forbidden: alert/prompt/confirm, window.open, navigation, localStorage, cookies, history, iframes. Keep ids/classes prefixed and self-contained.

VISUAL CRAFT CHECKLIST:
1. One clear focal idea + a strong composition grid; deliberate 3–5 colour palette (background, ink, 2 accents); consistent type scale; headline legible (>= 5vw at 1920) and supporting text >= 1.6vw.
2. Motion: ease everything (easeOutCubic/easeInOutCubic/spring-like back), stagger related items 60–120ms, add continuous subtle life (float, drift, pulse) after reveals; avoid linear robotic motion and abrupt jumps at loop points.
3. Richness without clutter: background field, main visual, accent shapes/connectors, highlights, and a quiet footer/source line. Avoid overlapping text or elements bleeding off-frame.
4. End state must be a finished poster frame; no half-faded text or empty canvas at the end.`;

/** Alias kept for the Browser Studio agent prompt module (imports STUDIO_RUNTIME_DOCS). */
export const STUDIO_RUNTIME_DOCS = STUDIO_PROMPT_DOCS;
