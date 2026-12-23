import { z } from "zod";

/**
 * A self-contained browser-rendered scene.
 *
 * The renderer:
 *   1. Loads `html` into an isolated Chromium page.
 *   2. For each frame N (0-indexed), sets `window.__IMAGINEER_FRAME__ = N`
 *      and dispatches `document.dispatchEvent(new CustomEvent("imagineer:frame", { detail: { frame: N } }))`.
 *   3. Screenshots the page as PNG and pipes it to FFmpeg.
 *
 * Scene HTML should be fully self-contained (inline scripts/styles or data: URIs).
 * External network requests are blocked in the render sandbox.
 */
export const browserSceneSchema = z.object({
  /** Full HTML document. Must be self-contained — no external network requests. */
  html: z.string().min(1),
  /** Output width in pixels. */
  width: z.number().int().min(1).max(7680).default(1920),
  /** Output height in pixels. */
  height: z.number().int().min(1).max(4320).default(1080),
  /** Frames per second. */
  fps: z.number().positive().max(120).default(30),
  /** Total number of frames to render. */
  durationInFrames: z.number().int().min(1).max(108000),
});

export type BrowserScene = z.output<typeof browserSceneSchema>;

export const BROWSER_SCENE_LIMITS = {
  maxDurationInFrames: 108000, // 60 min @ 30fps
  maxWidth: 7680,
  maxHeight: 4320,
  maxFps: 120,
  maxHtmlBytes: 10 * 1024 * 1024, // 10 MB
} as const;

/** Validates and normalises an untrusted browser scene. */
export function parseBrowserScene(
  input: unknown,
):
  | { success: true; scene: BrowserScene }
  | { success: false; errors: { path: string; message: string }[] } {
  const result = browserSceneSchema.safeParse(input);
  if (result.success) {
    const htmlBytes = new TextEncoder().encode(result.data.html).length;
    if (htmlBytes > BROWSER_SCENE_LIMITS.maxHtmlBytes) {
      return {
        success: false,
        errors: [
          {
            path: "html",
            message: `HTML exceeds ${BROWSER_SCENE_LIMITS.maxHtmlBytes / 1024 / 1024} MB limit.`,
          },
        ],
      };
    }
    return { success: true, scene: result.data };
  }
  return {
    success: false,
    errors: result.error.issues.slice(0, 20).map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

export function assertBrowserScene(input: unknown): BrowserScene {
  const result = parseBrowserScene(input);
  if (!result.success) {
    throw new Error(
      `Invalid browser scene: ${result.errors.map((e) => `${e.path || "(root)"}: ${e.message}`).join("; ")}`,
    );
  }
  return result.scene;
}
