import { RenderError } from "./errors";
import { renderVideo, type RenderResult, type RenderVideoOptions } from "./render";

/**
 * Modular rendering-engine seam for the future Unified Creative Execution
 * Engine. The native composition renderer is the only available engine today;
 * additional engines can be registered without touching the worker or the
 * composition pipeline. Motion Canvas is registered but unavailable here for
 * the documented deployment reasons (no Node renderer; Chromium + Vite dev
 * server required; GPLv3 exporter).
 */

export type EngineId = "native" | "motion-canvas";

export interface EngineAvailability {
  available: boolean;
  reason?: string;
}

export interface RenderEngine {
  id: EngineId;
  name: string;
  /** Cheap, synchronous capability check (no side effects). */
  available(): EngineAvailability;
  render(options: RenderVideoOptions): Promise<RenderResult>;
}

const nativeEngine: RenderEngine = {
  id: "native",
  name: "Imagineer native (SVG + resvg + ffmpeg)",
  available: () => ({ available: true }),
  render: (options) => renderVideo(options),
};

const motionCanvasEngine: RenderEngine = {
  id: "motion-canvas",
  name: "Motion Canvas",
  available: () => ({
    available: false,
    reason:
      "Motion Canvas has no Node renderer: it needs a real browser (Chromium) plus its Vite dev server, " +
      "and @motion-canvas/ffmpeg is GPLv3. It is not installed in this worker image.",
  }),
  render: async () => {
    throw new RenderError(
      "Motion Canvas is not available in this deployment. See docs/ENGINE_INTEGRATION.md.",
    );
  },
};

const ENGINES: readonly RenderEngine[] = [nativeEngine, motionCanvasEngine];

export function listEngines(): Array<{
  id: EngineId;
  name: string;
  available: boolean;
  reason?: string;
}> {
  return ENGINES.map((engine) => ({ id: engine.id, name: engine.name, ...engine.available() }));
}

export function getRenderEngine(id: EngineId): RenderEngine | undefined {
  return ENGINES.find((engine) => engine.id === id);
}
