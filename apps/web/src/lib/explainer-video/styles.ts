import "server-only";

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Explainer Video template library (doorlessai/explainer-video, MIT).
 *
 * The 132 styles are vendored under apps/web/vendor/batch2/explainer-video. This module
 * reads their metadata and builds the render-job marker documents; the browser
 * renderer worker serves the same vendored runtime over loopback HTTP during a
 * render (no CDN / GitHub Pages dependency).
 */

export interface ExplainerStyleSummary {
  id: string;
  title: string;
  titleZh: string;
  tagline: string;
  taglineZh: string;
  station: string;
  stationTitle: string;
  order: number;
  durationSeconds: number;
  fps: number;
  supports: string[];
  tech: string[];
  bestFor: string[];
  palette: string[];
  bgm: string | null;
  demoTitle: string;
  benchmarkChannel: {
    name?: string;
    handle?: string;
    subscribersDisplay?: string;
    referenceTitle?: string;
  } | null;
}

export interface ExplainerStyleBundle extends ExplainerStyleSummary {
  styleJson: Record<string, unknown>;
  styleMarkdown: string;
  demoHtml: string;
}

const STYLE_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

export function isExplainerStyleId(value: unknown): value is string {
  return typeof value === "string" && STYLE_ID_RE.test(value);
}

/** Resolves the vendored Explainer Video directory. */
export function explainerVideoRoot(): string {
  const override = process.env.EXPLAINER_VIDEO_ROOT?.trim();
  if (override && existsSync(join(override, "styles"))) return resolve(override);
  const candidates = [
    join(process.cwd(), "vendor", "batch2", "explainer-video"),
    join(process.cwd(), "apps", "web", "vendor", "batch2", "explainer-video"),
    join(process.cwd(), "..", "vendor", "batch2", "explainer-video"),
    join(process.cwd(), "..", "..", "apps", "web", "vendor", "batch2", "explainer-video"),
    join(process.cwd(), "..", "..", "vendor", "batch2", "explainer-video"),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "styles"))) return resolve(candidate);
  }
  return resolve(candidates[0]!);
}

export function explainerStylesAvailable(): boolean {
  return existsSync(join(explainerVideoRoot(), "styles"));
}

let cachedStyles: ExplainerStyleSummary[] | null = null;

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function toSummary(raw: Record<string, unknown>, id: string): ExplainerStyleSummary {
  const benchmark =
    raw.benchmarkChannel && typeof raw.benchmarkChannel === "object"
      ? (raw.benchmarkChannel as Record<string, unknown>)
      : null;
  return {
    id: str(raw.id, id),
    title: str(raw.titleEn, id),
    titleZh: str(raw.titleZh),
    tagline: str(raw.taglineEn),
    taglineZh: str(raw.taglineZh),
    station: str(raw.station, "uncategorised"),
    stationTitle: str(raw.stationTitleEn, "Other"),
    order: typeof raw.order === "number" ? raw.order : 9999,
    durationSeconds:
      typeof raw.duration === "number" && raw.duration > 0 ? Math.min(raw.duration, 300) : 12,
    fps: typeof raw.fps === "number" && raw.fps >= 1 && raw.fps <= 120 ? raw.fps : 30,
    supports: stringList(raw.supports),
    tech: stringList(raw.tech),
    bestFor: stringList(raw.bestForEn ?? raw.bestFor),
    palette: stringList(raw.palette),
    bgm: typeof raw.bgm === "string" ? raw.bgm : null,
    demoTitle: str(raw.demoTitleEn, id),
    benchmarkChannel: benchmark
      ? {
          name: str(benchmark.name) || undefined,
          handle: str(benchmark.handle) || undefined,
          subscribersDisplay: str(benchmark.subscribersDisplay) || undefined,
          referenceTitle: str(benchmark.referenceTitle) || undefined,
        }
      : null,
  };
}

/** Lists all vendored Explainer Video styles, ordered by station then order. */
export function listExplainerStyles(): ExplainerStyleSummary[] {
  if (cachedStyles) return cachedStyles;
  const root = explainerVideoRoot();
  const stylesDir = join(root, "styles");
  if (!existsSync(stylesDir)) {
    cachedStyles = [];
    return cachedStyles;
  }
  const styles: ExplainerStyleSummary[] = [];
  for (const entry of readdirSync(stylesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !STYLE_ID_RE.test(entry.name)) continue;
    const file = join(stylesDir, entry.name, "style.json");
    if (!existsSync(file)) continue;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      styles.push(toSummary(raw, entry.name));
    } catch {
      // A malformed style is skipped; the other 131 remain selectable.
    }
  }
  styles.sort(
    (a, b) => a.station.localeCompare(b.station) || a.order - b.order || a.id.localeCompare(b.id),
  );
  cachedStyles = styles;
  return styles;
}

export interface ExplainerStyleStation {
  id: string;
  title: string;
  styles: ExplainerStyleSummary[];
}

/** Groups styles by their 8 upstream "stations" (categories). */
export function explainerStyleStations(styles = listExplainerStyles()): ExplainerStyleStation[] {
  const map = new Map<string, ExplainerStyleStation>();
  for (const style of styles) {
    const station = map.get(style.station) ?? {
      id: style.station,
      title: style.stationTitle,
      styles: [],
    };
    station.styles.push(style);
    map.set(style.station, station);
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function getExplainerStyle(id: string): ExplainerStyleSummary | null {
  if (!isExplainerStyleId(id)) return null;
  return listExplainerStyles().find((style) => style.id === id) ?? null;
}

/** Loads the full style bundle (metadata, STYLE.md, demo document). */
export function getExplainerStyleBundle(id: string): ExplainerStyleBundle | null {
  if (!isExplainerStyleId(id)) return null;
  const root = explainerVideoRoot();
  const dir = join(root, "styles", id);
  const jsonFile = join(dir, "style.json");
  const demoFile = join(dir, "demo", "index.html");
  if (!existsSync(jsonFile) || !existsSync(demoFile)) return null;
  try {
    const raw = JSON.parse(readFileSync(jsonFile, "utf8")) as Record<string, unknown>;
    const mdFile = join(dir, "STYLE.md");
    return {
      ...toSummary(raw, id),
      styleJson: raw,
      styleMarkdown: existsSync(mdFile) ? readFileSync(mdFile, "utf8") : "",
      demoHtml: readFileSync(demoFile, "utf8"),
    };
  } catch {
    return null;
  }
}

/** Maps the production aspect to the upstream capture aspect. */
export function explainerAspectFor(width: number, height: number): "16:9" | "9:16" {
  return height > width ? "9:16" : "16:9";
}

export interface ExplainerSceneSpec {
  styleId: string;
  aspect: "16:9" | "9:16";
  /** Set when the production requested a duration different from the demo's. */
  durationSeconds?: number;
}

/**
 * Builds the tiny scene document queued into `browser_render_jobs`. The
 * browser renderer detects the marker and renders the vendored style demo with
 * its native `window.seekTo(seconds)` capture protocol. The DB engine stays
 * `browser_scene`, so no migration is required.
 */
export function buildExplainerSceneHtml(spec: ExplainerSceneSpec): {
  html: string;
  details: Record<string, unknown>;
} {
  if (!isExplainerStyleId(spec.styleId)) {
    throw new Error(`Invalid Explainer Video style id: ${String(spec.styleId)}`);
  }
  const style = getExplainerStyle(spec.styleId);
  if (!style) throw new Error(`Unknown Explainer Video style: ${spec.styleId}`);
  const aspect = spec.aspect === "9:16" ? "9:16" : "16:9";
  const payload = JSON.stringify({
    styleId: spec.styleId,
    aspect,
    ...(spec.durationSeconds ? { durationSeconds: spec.durationSeconds } : {}),
  }).replace(/</g, "\\u003c");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="imagineer-engine" content="explainer-video"><meta name="imagineer-style" content="${spec.styleId}"><script id="imagineer-explainer-spec" type="application/json">${payload}</script><title>${style.title.replace(/[<>&]/g, "")}</title></head><body></body></html>`;
  return {
    html,
    details: {
      styleId: spec.styleId,
      styleTitle: style.title,
      aspect,
      demoDurationSeconds: style.durationSeconds,
      fps: style.fps,
      engine: "explainer.video",
    },
  };
}

const PREVIEW_BASE = "/sandbox/explainer-video/files";

/**
 * Rewrites a style demo so its `/core/runtime` and `/node_modules/three`
 * imports load from the same-origin preview route (the demo otherwise expects
 * the upstream repo root as the server root). Used only for the Studio preview;
 * production rendering serves the vendored directory directly over loopback.
 */
export function buildExplainerPreviewHtml(styleId: string): string | null {
  const bundle = getExplainerStyleBundle(styleId);
  if (!bundle) return null;
  const html = bundle.demoHtml
    .replace(/\/core\/runtime\//g, `${PREVIEW_BASE}/core/runtime/`)
    .replace(/\/node_modules\/three\//g, `${PREVIEW_BASE}/node_modules/three/`);
  return html;
}
