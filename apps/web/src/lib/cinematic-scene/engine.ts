import "server-only";

import { buildBrowserStudioHtml } from "@/lib/browser-studio/html";
import {
  CINEMATIC_ENGINE_ID,
  CINEMATIC_TEMPLATES,
  CINEMATIC_QUALITY_PRESETS,
  cinematicRenderSize,
  cinematicSceneDurationSeconds,
  parseCinematicSceneSpec,
  type CinematicQuality,
  type CinematicSceneSpec,
  type CinematicTemplateInfo,
} from "./types";
import { THREE_CINEMATIC_FILES, THREE_CINEMATIC_PACKAGES } from "./three-source";

/**
 * Cinematic Scene Studio — extensible scene-engine interface.
 *
 * The studio, AI planner, persistence and render workflow only know this
 * interface and the scene specification. A future engine (another Three.js
 * scene engine or cinematic skill) can register itself here without changing
 * the application: it declares its templates, compiles the same validated
 * spec into Browser Studio files/HTML, and reuses the existing browser worker
 * and FFmpeg pipeline.
 */
export interface CinematicBuildOptions {
  /** Compile the live preview variant (Browser Studio rAF loop). */
  preview?: boolean;
  /** Override the render quality; defaults to spec.quality. */
  quality?: CinematicQuality;
}

export interface CinematicSceneBuildResult {
  engineId: string;
  files: { html: string; css: string; js: string };
  html: string;
  htmlBytes: number;
  packages: string[];
  spec: CinematicSceneSpec;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frameCount: number;
  quality: CinematicQuality;
  output: { width: number; height: number; renderScale: number };
}

export interface CinematicSceneEngine {
  id: string;
  label: string;
  description: string;
  version: string;
  templates: readonly CinematicTemplateInfo[];
  compile(spec: CinematicSceneSpec, options?: CinematicBuildOptions): CinematicSceneBuildResult;
}

function compileThreeCinematic(
  spec: CinematicSceneSpec,
  options: CinematicBuildOptions = {},
): CinematicSceneBuildResult {
  const quality = options.quality ?? spec.quality;
  const effective: CinematicSceneSpec = { ...spec, quality };
  const size = cinematicRenderSize(quality, spec.orientation);
  const durationSeconds = cinematicSceneDurationSeconds(effective);
  const frameCount = Math.max(1, Math.round(durationSeconds * size.fps));
  const built = buildBrowserStudioHtml({
    files: THREE_CINEMATIC_FILES,
    spec: {
      title: effective.title,
      subtitle: effective.subtitle,
      durationSeconds,
      width: size.width,
      height: size.height,
      fps: size.fps,
      packages: [...THREE_CINEMATIC_PACKAGES],
      preview: options.preview === true,
      data: effective as unknown as Record<string, unknown>,
    },
  });
  return {
    engineId: CINEMATIC_ENGINE_ID,
    files: THREE_CINEMATIC_FILES,
    html: built.html,
    htmlBytes: built.htmlBytes,
    packages: built.packages,
    spec: effective,
    width: size.width,
    height: size.height,
    fps: size.fps,
    durationSeconds,
    frameCount,
    quality,
    output: { width: size.width, height: size.height, renderScale: size.renderScale },
  };
}

const THREE_CINEMATIC_ENGINE: CinematicSceneEngine = {
  id: CINEMATIC_ENGINE_ID,
  label: "Three.js Cinematic Engine",
  description:
    "Structured Three.js worlds with volumetric cloud sea, god rays, sky/atmosphere shaders, film post-processing and validated camera presets/keyframes. Runs in the existing Browser Studio sandbox and browser renderer.",
  version: "1.0.0",
  templates: CINEMATIC_TEMPLATES,
  compile: compileThreeCinematic,
};

const ENGINES = new Map<string, CinematicSceneEngine>([
  [THREE_CINEMATIC_ENGINE.id, THREE_CINEMATIC_ENGINE],
]);

export function registerCinematicSceneEngine(engine: CinematicSceneEngine): void {
  if (!engine || typeof engine.id !== "string" || typeof engine.compile !== "function") {
    throw new Error("A cinematic scene engine needs an id and a compile() function.");
  }
  ENGINES.set(engine.id, engine);
}

export function getCinematicSceneEngine(
  id: string = CINEMATIC_ENGINE_ID,
): CinematicSceneEngine | undefined {
  return ENGINES.get(id);
}

export function listCinematicSceneEngines(): CinematicSceneEngine[] {
  return [...ENGINES.values()];
}

export const DEFAULT_CINEMATIC_ENGINE_ID = CINEMATIC_ENGINE_ID;

/** Compiles a validated spec using the registered engine. */
export function compileCinematicScene(
  specInput: unknown,
  options: CinematicBuildOptions = {},
  engineId: string = DEFAULT_CINEMATIC_ENGINE_ID,
): CinematicSceneBuildResult {
  const spec = parseCinematicSceneSpec(specInput);
  const engine = getCinematicSceneEngine(engineId);
  if (!engine) throw new Error(`Unknown cinematic scene engine "${engineId}".`);
  return engine.compile(spec, options);
}

/** Preview HTML for the live studio iframe: low resolution, rAF preview mode. */
export function buildCinematicPreviewHtml(
  spec: CinematicSceneSpec,
  engineId: string = DEFAULT_CINEMATIC_ENGINE_ID,
): CinematicSceneBuildResult {
  return compileCinematicScene(spec, { preview: true, quality: "preview" }, engineId);
}

export function cinematicEnginePresets() {
  return CINEMATIC_QUALITY_PRESETS;
}

export type { CinematicQuality, CinematicSceneSpec, CinematicTemplateInfo };
