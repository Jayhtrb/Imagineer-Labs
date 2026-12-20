import "server-only";

import { isSceneEngineId, type SceneEngineId } from "@imagineer/production";
import { HUASHU_RUNTIME_JS } from "./vendor/huashu-runtime";
import { RUNTIME_JS as PAPERCRAFT_RUNTIME_JS } from "./vendor/papercraft-runtime";
import { RUNTIME_JS as LINEART_RUNTIME_JS } from "./vendor/lineart-runtime";
import { GSAP_JS } from "./vendor/gsap-runtime";
import {
  buildExplainerSceneHtml,
  explainerAspectFor,
  listExplainerStyles,
} from "@/lib/explainer-video/styles";

export interface SceneContent {
  title: string;
  headline: string;
  narration: string;
  sceneIndex: number;
  sceneCount: number;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
}

export interface SceneRenderOverrides {
  /** Huashu grammar override (t1_3b1b | t3_finance_chart | y3_whiteboard | y5_kinetic_type). */
  grammar?: string;
  theme?: string;
  /** Finance chart data for the t3_finance_chart grammar. */
  chart?: unknown;
  /** Papercraft palette override. */
  palette?: Record<string, unknown>;
  /** Explainer Video style id override (engine explainer.video). */
  styleId?: string;
}

export interface BuiltSceneHtml {
  engine: SceneEngineId;
  html: string;
  htmlBytes: number;
  details: Record<string, unknown>;
}

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function clipText(text: string, max = 70): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

function secondsLabel(frames: number, fps: number): number {
  return Math.round((frames / fps) * 1000) / 1000;
}

const HUASHU_GRAMMARS = [
  "y5_kinetic_type",
  "y3_whiteboard",
  "t1_3b1b",
  "t3_finance_chart",
] as const;

function huashuSpec(content: SceneContent, overrides: SceneRenderOverrides) {
  const duration = secondsLabel(content.durationInFrames, content.fps);
  const requested = overrides.grammar;
  const grammar =
    requested && (HUASHU_GRAMMARS as readonly string[]).includes(requested)
      ? requested
      : content.sceneIndex % 2 === 0
        ? "y5_kinetic_type"
        : "y3_whiteboard";
  const headline = clipText(content.headline || content.title, 46);
  const narration = clipText(content.narration, 110);
  const theme = overrides.theme ?? (grammar === "y5_kinetic_type" ? "poster" : "chalk");
  const cues: Array<Record<string, unknown>> = [];
  if (grammar === "y5_kinetic_type") {
    cues.push({
      at: 0.15,
      kind: "point",
      text: headline,
      sub: narration,
      data: { label: "01" },
    });
  } else if (grammar === "y3_whiteboard") {
    cues.push({ at: 0.12, kind: "point", text: headline });
    if (narration) {
      cues.push({
        at: Math.max(0.7, Math.min(duration * 0.5, duration - 1.2)),
        kind: "point",
        text: clipText(narration, 68),
      });
      cues.push({ at: Math.max(1.0, duration - 0.9), kind: "highlight", data: { index: 0 } });
    }
  } else if (grammar === "t1_3b1b") {
    cues.push({ at: 0.12, kind: "title", text: headline });
    if (narration) {
      cues.push({
        at: Math.max(0.7, duration * 0.42),
        kind: "point",
        text: clipText(narration, 80),
      });
    }
  } else {
    // t3_finance_chart: caller must supply data.series via overrides.chart; if
    // absent we still produce an honest text-first chart of one prototype bar
    // only when chart data is provided. Default to y5-like text page otherwise.
    if (overrides.chart && typeof overrides.chart === "object") {
      return {
        grammar: "t3_finance_chart",
        duration,
        fps: content.fps,
        width: content.width,
        height: content.height,
        theme: overrides.theme ?? "paper",
        data: overrides.chart,
        cues: [
          { at: 0.25, kind: "bar", data: { index: [0] } },
          { at: Math.max(0.8, duration * 0.55), kind: "highlight" },
        ],
      };
    }
    cues.push({ at: 0.15, kind: "point", text: headline, sub: narration, data: { label: "01" } });
    return {
      grammar: "y5_kinetic_type",
      duration,
      fps: content.fps,
      width: content.width,
      height: content.height,
      theme: overrides.theme ?? "poster",
      cues,
    };
  }
  return {
    grammar,
    duration,
    fps: content.fps,
    width: content.width,
    height: content.height,
    theme,
    cues,
  };
}

function huashuHtml(content: SceneContent, overrides: SceneRenderOverrides): BuiltSceneHtml {
  const spec = huashuSpec(content, overrides);
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#111;overflow:hidden}canvas{display:block;width:100vw;height:100vh}</style></head><body><canvas id="c" width="${content.width}" height="${content.height}"></canvas><input id="scrub" type="range" style="display:none"><span id="tt" style="display:none"></span><script>window.CLIP_SPEC = ${inlineJson(spec)};</script><script>${HUASHU_RUNTIME_JS}</script></body></html>`;
  return {
    engine: "huashu.motion",
    html,
    htmlBytes: Buffer.byteLength(html),
    details: { grammar: spec.grammar, theme: spec.theme ?? null, cues: spec.cues.length },
  };
}

function papercraftHtml(content: SceneContent, overrides: SceneRenderOverrides): BuiltSceneHtml {
  const spec = {
    width: content.width,
    height: content.height,
    fps: content.fps,
    duration: secondsLabel(content.durationInFrames, content.fps),
    title: clipText(content.headline || content.title, 42),
    subtitle: clipText(content.narration, 68),
    ...(overrides.palette ? { palette: overrides.palette } : {}),
  };
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#cfc4a1;overflow:hidden}</style></head><body><script>window.__IMAGINEER_READY__=false;window.__PAPERCRAFT_SPEC__=${inlineJson(spec)};</script><script>${PAPERCRAFT_RUNTIME_JS}</script></body></html>`;
  return {
    engine: "papercraft.scene",
    html,
    htmlBytes: Buffer.byteLength(html),
    details: { title: spec.title, subtitle: spec.subtitle },
  };
}

function lineartHtml(content: SceneContent, overrides: SceneRenderOverrides): BuiltSceneHtml {
  void overrides;
  const spec = {
    width: content.width,
    height: content.height,
    fps: content.fps,
    duration: secondsLabel(content.durationInFrames, content.fps),
    title: clipText(content.headline || content.title, 34),
    subtitle: clipText(content.narration, 62),
  };
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden;background:#fbf8f1}#stage{position:fixed;inset:0}svg{display:block;width:100vw;height:100vh;--paper:#fbf8f1}</style></head><body><div id="stage"></div><script>window.__IMAGINEER_READY__=false;window.__LINEART_SPEC__=${inlineJson(spec)};</script><script>${LINEART_RUNTIME_JS}</script></body></html>`;
  return {
    engine: "lineart.animation",
    html,
    htmlBytes: Buffer.byteLength(html),
    details: { title: spec.title, subtitle: spec.subtitle },
  };
}

function explainerVideoHtml(
  content: SceneContent,
  overrides: SceneRenderOverrides,
): BuiltSceneHtml {
  const aspect = explainerAspectFor(content.width, content.height);
  const styles = listExplainerStyles().filter(
    (style) => style.supports.length === 0 || style.supports.includes(aspect),
  );
  if (styles.length === 0) {
    throw new Error(
      "Explainer Video styles are not vendored (expected apps/web/vendor/batch2/explainer-video/styles).",
    );
  }
  const requested = overrides.styleId?.trim();
  let styleId: string;
  if (requested) {
    const match = styles.find((style) => style.id === requested);
    if (!match) {
      throw new Error(`Unknown Explainer Video style "${requested}" for ${aspect}.`);
    }
    styleId = match.id;
  } else {
    styleId = styles[content.sceneIndex % styles.length]!.id;
  }
  const durationSeconds = secondsLabel(content.durationInFrames, content.fps);
  const built = buildExplainerSceneHtml({
    styleId,
    aspect,
    durationSeconds,
  });
  return {
    engine: "explainer.video",
    html: built.html,
    htmlBytes: Buffer.byteLength(built.html),
    details: built.details,
  };
}

function hyperframesHtml(content: SceneContent): BuiltSceneHtml {
  const duration = secondsLabel(content.durationInFrames, content.fps);
  const title = clipText(content.headline || content.title, 56);
  const sub = clipText(content.narration, 110);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0e1a2b;color:#f7f2e7;font-family:Georgia,'Times New Roman',serif}
#root{position:relative;width:${content.width}px;height:${content.height}px;overflow:hidden;background:radial-gradient(circle at 20% 20%,#2d5a7b,#0e1a2b 70%)}
.clip{position:absolute;left:0;top:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;flex-direction:column;padding:0 7%;box-sizing:border-box}
.kicker{font-family:Arial,Helvetica,sans-serif;letter-spacing:.28em;text-transform:uppercase;font-size:${Math.round(content.height * 0.03)}px;color:#f4c95d;margin-bottom:${Math.round(content.height * 0.03)}px}
h1{font-size:${Math.round(content.height * 0.12)}px;line-height:1.02;margin:0;text-align:center;font-weight:700;max-width:90%}
p{font-size:${Math.round(content.height * 0.045)}px;line-height:1.4;margin:${Math.round(content.height * 0.035)}px 0 0;color:#d9e2ec;text-align:center;max-width:82%}
.bar{width:${Math.round(content.width * 0.12)}px;height:${Math.max(3, Math.round(content.height * 0.008))}px;background:#f4c95d;margin-top:${Math.round(content.height * 0.045)}px;transform-origin:left center}
</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${duration}" data-width="${content.width}" data-height="${content.height}" data-fps="${content.fps}">
  <div class="clip" data-start="0" data-duration="${duration}" data-track-index="0">
    <div class="kicker">Imagineer Labs · HyperFrames</div>
    <h1 id="title">${esc(title)}</h1>
    <div class="bar" id="bar"></div>
    <p id="sub">${esc(sub)}</p>
  </div>
</div>
<script>${GSAP_JS}</script>
<script>
  const tl = gsap.timeline({ paused: true });
  tl.fromTo("#title", { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out" }, 0);
  tl.fromTo("#sub", { opacity: 0 }, { opacity: 1, duration: 0.45 }, 0.35);
  tl.fromTo("#bar", { scaleX: 0 }, { scaleX: 1, duration: 0.75, ease: "power2.out" }, 0.2);
  window.__timelines = window.__timelines || {};
  window.__timelines["main"] = tl;
</script>
</body></html>`;
  return {
    engine: "hyperframes.render",
    html,
    htmlBytes: Buffer.byteLength(html),
    details: { title, durationSeconds: duration },
  };
}

export function buildSceneHtml(
  engine: SceneEngineId,
  content: SceneContent,
  overrides: SceneRenderOverrides = {},
): BuiltSceneHtml {
  if (!isSceneEngineId(engine)) throw new Error(`Unknown Wave 1 scene engine: ${String(engine)}`);
  const built =
    engine === "huashu.motion"
      ? huashuHtml(content, overrides)
      : engine === "papercraft.scene"
        ? papercraftHtml(content, overrides)
        : engine === "lineart.animation"
          ? lineartHtml(content, overrides)
          : engine === "explainer.video"
            ? explainerVideoHtml(content, overrides)
            : hyperframesHtml(content);
  if (built.htmlBytes > 10 * 1024 * 1024) {
    throw new Error(
      `Generated scene HTML is ${(built.htmlBytes / 1024 / 1024).toFixed(1)} MB (limit 10 MB).`,
    );
  }
  return built;
}
