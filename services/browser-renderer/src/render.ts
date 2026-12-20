import { spawn } from "node:child_process";
import { assertBrowserScene } from "@imagineer/scene-core";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

export interface BrowserRenderProgress {
  frame: number;
  totalFrames: number;
  progress: number;
}

export interface BrowserRenderOptions {
  /** Untrusted input — validated before rendering. */
  scene: unknown;
  /** Absolute path for the output MP4. */
  output: string;
  ffmpegPath?: string;
  chromiumPath?: string;
  signal?: AbortSignal;
  onProgress?: (progress: BrowserRenderProgress) => void;
  /** Render only the first N frames (previews / tests). */
  maxFrames?: number;
  /** libx264 CRF (0–51, lower = higher quality). Default 23. */
  crf?: number;
  /** libx264 preset. Default "fast". */
  preset?: "ultrafast" | "superfast" | "veryfast" | "faster" | "fast" | "medium" | "slow";
  /** How long to wait for window.__IMAGINEER_READY__ === true when a page defines it. */
  readyTimeoutMs?: number;
  /** Force --single-process Chromium (used on macOS sandboxes where Mach bootstrap is blocked). */
  singleProcess?: boolean;
}

function launchArgs(singleProcess: boolean): string[] {
  const args = [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    // Software WebGL (Three.js / shader scenes) without a GPU: ANGLE on the
    // bundled SwiftShader Vulkan backend. Chromium no longer exposes a WebGL
    // context for software rendering unless `--enable-unsafe-swiftshader` is
    // passed, and without `--use-angle=swiftshader` headless Chromium's GPU
    // process crashes on a GPU-less host. Verified against the bundled
    // headless shell: WebGL2 renders "ANGLE (Google, Vulkan 1.3.0 (SwiftShader
    // Device (Subzero)), SwiftShader driver)" with these flags. Canvas2D and
    // plain HTML/CSS scenes are unaffected.
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
    // Block all external network requests in the render sandbox
    "--disable-web-security",
    "--disable-background-networking",
  ];
  if (singleProcess) args.push("--single-process", "--disable-gpu-compositing");
  return args;
}

function looksLikeSandboxBrowserFailure(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return /MachPortRendezvous|bootstrap_check_in|Target page, context or browser has been closed|Target closed|Broken pipe|EPIPE|browser has been closed/i.test(
    message,
  );
}

export interface IsolatedBrowserOptions {
  chromiumPath: string;
  singleProcess: boolean;
}

export async function launchIsolatedBrowser(options: IsolatedBrowserOptions): Promise<Browser> {
  const launch = (singleProcess: boolean) =>
    chromium.launch({
      executablePath: options.chromiumPath,
      args: launchArgs(singleProcess),
      headless: true,
    });
  if (options.singleProcess) return launch(true);
  try {
    return await launch(false);
  } catch (error) {
    // An agent's macOS seatbelt blocks Chromium's Mach bootstrap; the only
    // browser launch it permits is one process over a pipe. Retrying with
    // --single-process keeps the same isolated page and network policy.
    if (process.platform !== "darwin" || !looksLikeSandboxBrowserFailure(error)) throw error;
    return launch(true);
  }
}

export interface OpenScenePageOptions {
  html: string;
  width: number;
  height: number;
}

export interface OpenedScenePage {
  context: BrowserContext;
  page: Page;
  /** Page errors and console errors observed for this page. */
  pageErrors: string[];
}

/**
 * Creates an isolated browser context for a self-contained scene: blocks all
 * outbound network except data:/blob:/about: URIs, loads the scene HTML, and
 * records page/console errors. Shared by video rendering and Studio previews
 * so both enforce the same sandbox, viewport and diagnostics contract.
 */
export async function openScenePage(
  browser: Browser,
  options: OpenScenePageOptions,
): Promise<OpenedScenePage> {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    // Block external requests to enforce self-contained scene rule
    serviceWorkers: "block",
  });

  // Block outbound network except data: and blob: URIs
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:")) {
      return route.continue();
    }
    // Allow inline resources loaded from the page itself
    if (route.request().resourceType() === "document") {
      return route.continue();
    }
    return route.abort("blockedbyclient");
  });

  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") pageErrors.push(msg.text());
  });

  // Load the scene HTML
  await page.setContent(options.html, { waitUntil: "domcontentloaded" });

  return { context, page, pageErrors };
}

export interface SceneReadiness {
  /** Whether the page defines window.__IMAGINEER_READY__. */
  defined: boolean;
  /** Whether the scene reached ready (true immediately when not defined). */
  ready: boolean;
  /** Value of window.__IMAGINEER_ERROR__ when the scene failed, else null. */
  runtimeError: string | null;
  /** True when a soft readiness wait timed out before ready/error. */
  timedOut: boolean;
}

export interface AwaitSceneReadyOptions {
  readyTimeoutMs?: number;
  /**
   * When true (default) a scene that reports __IMAGINEER_ERROR__ (or fails to
   * become ready) rejects, matching video render semantics. When false the
   * failure is reported in the readiness result so a Studio preview can still
   * capture a diagnostic frame.
   */
  strict?: boolean;
}

/**
 * Runs the `window.__IMAGINEER_READY__` / `window.__IMAGINEER_ERROR__`
 * readiness handshake for a page loaded by `openScenePage`. Pages that do not
 * define `__IMAGINEER_READY__` are considered ready immediately.
 */
export async function awaitSceneReady(
  page: Page,
  options: AwaitSceneReadyOptions = {},
): Promise<SceneReadiness> {
  const timeout = options.readyTimeoutMs ?? 20_000;
  const strict = options.strict ?? true;

  // Engines may need to load fonts/images or finish a build. A page that
  // defines window.__IMAGINEER_READY__ explicitly opts into the readiness
  // handshake; simple templates do not define it and start immediately.
  const handshake = await page.evaluate(() => ({
    defined:
      typeof (window as unknown as Record<string, unknown>).__IMAGINEER_READY__ !== "undefined",
    ready: (window as unknown as Record<string, unknown>).__IMAGINEER_READY__ === true,
  }));
  if (!handshake.defined) {
    return { defined: false, ready: true, runtimeError: null, timedOut: false };
  }

  let timedOut = false;
  try {
    // NOTE: Playwright's second argument is the page-function argument; the
    // options object must come third or the timeout is silently ignored.
    await page.waitForFunction(
      () => {
        const w = window as unknown as Record<string, unknown>;
        return w.__IMAGINEER_READY__ === true || typeof w.__IMAGINEER_ERROR__ === "string";
      },
      undefined,
      { timeout },
    );
  } catch (error) {
    if (strict) throw error;
    timedOut = true;
  }

  const state = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const failure = w.__IMAGINEER_ERROR__;
    return {
      ready: w.__IMAGINEER_READY__ === true,
      runtimeError: typeof failure === "string" && failure.trim() ? failure : null,
    };
  });
  if (strict && state.runtimeError) {
    throw new BrowserRenderError(`Scene failed to become ready: ${state.runtimeError}`);
  }
  return {
    defined: true,
    ready: state.ready,
    runtimeError: state.runtimeError,
    timedOut,
  };
}

export interface BrowserRenderResult {
  output: string;
  frames: number;
  durationSeconds: number;
  renderMs: number;
}

export class BrowserRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserRenderError";
  }
}

/**
 * Builds FFmpeg args that read a sequence of PNG frames from stdin
 * (image2pipe demuxer) and encode to H.264 MP4.
 */
export function buildFfmpegArgs({
  width,
  height,
  fps,
  durationInFrames,
  output,
  crf = 23,
  preset = "fast",
}: {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  output: string;
  crf?: number;
  preset?: string;
}): string[] {
  void width;
  void height; // dimensions come from the PNG stream itself
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    // Read PNG frames from stdin
    "-f",
    "image2pipe",
    "-vcodec",
    "png",
    "-framerate",
    String(fps),
    "-i",
    "pipe:0",
    // Encode
    "-c:v",
    "libx264",
    "-crf",
    String(crf),
    "-preset",
    preset,
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    // Exact frame count guard
    "-frames:v",
    String(durationInFrames),
    output,
  ];
}

/** Spawns ffmpeg and streams PNG frames into stdin with backpressure. */
export function encode(
  ffmpegPath: string,
  args: string[],
  produce: (write: (chunk: Buffer) => Promise<void>) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(error);
    };

    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on("error", (err) =>
      fail(new BrowserRenderError(`Could not start ffmpeg (${ffmpegPath}): ${err.message}`)),
    );
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolve();
      else
        reject(
          new BrowserRenderError(
            `ffmpeg exited with code ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
    child.stdin.on("error", () => {
      // EPIPE: ffmpeg exited early; close handler reports why.
    });
    signal?.addEventListener("abort", () => fail(new BrowserRenderError("Render canceled.")), {
      once: true,
    });

    const write = (chunk: Buffer): Promise<void> =>
      new Promise<void>((ok) => {
        if (child.stdin.write(chunk)) ok();
        else child.stdin.once("drain", ok);
      });

    produce(write)
      .then(() => child.stdin.end())
      .catch(fail);
  });
}

/**
 * Launches an isolated Chromium page, advances scene time frame-by-frame,
 * and streams PNG screenshots to FFmpeg.
 *
 * The scene HTML communicates scene time via two contracts:
 *   - `window.__IMAGINEER_FRAME__`   (integer frame index)
 *   - `window.__IMAGINEER_SECONDS__` (float seconds)
 *   - `document` CustomEvent `"imagineer:frame"` with `{ detail: { frame, seconds } }`
 *
 * Scenes should be fully self-contained (no external network requests).
 */
export async function renderBrowserScene(
  options: BrowserRenderOptions,
): Promise<BrowserRenderResult> {
  const started = performance.now();
  const scene = assertBrowserScene(options.scene);
  const { width, height, fps } = scene;
  const totalFrames = Math.min(scene.durationInFrames, options.maxFrames ?? scene.durationInFrames);

  const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const chromiumPath =
    options.chromiumPath ??
    process.env.CHROMIUM_PATH ??
    "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";

  const ffmpegArgs = buildFfmpegArgs({
    width,
    height,
    fps,
    durationInFrames: totalFrames,
    output: options.output,
    crf: options.crf,
    preset: options.preset,
  });

  let browser: Browser | null = null;
  let page: Page | null = null;
  let pageErrors: string[] = [];

  try {
    browser = await launchIsolatedBrowser({
      chromiumPath,
      singleProcess: options.singleProcess ?? process.env.BROWSER_RENDER_SINGLE_PROCESS === "1",
    });

    const opened = await openScenePage(browser, { html: scene.html, width, height });
    page = opened.page;
    pageErrors = opened.pageErrors;

    // Engines may need to load fonts/images or finish a build. A page that
    // defines window.__IMAGINEER_READY__ explicitly opts into the readiness
    // handshake; simple templates do not define it and start immediately.
    await awaitSceneReady(page, { readyTimeoutMs: options.readyTimeoutMs });

    // Render frames
    await encode(
      ffmpegPath,
      ffmpegArgs,
      async (write) => {
        for (let frame = 0; frame < totalFrames; frame++) {
          if (options.signal?.aborted) {
            throw new BrowserRenderError("Render canceled.");
          }

          // Advance scene time deterministically
          await page!.evaluate(
            ({ f, s }: { f: number; s: number }) => {
              (window as unknown as Record<string, unknown>).__IMAGINEER_FRAME__ = f;
              (window as unknown as Record<string, unknown>).__IMAGINEER_SECONDS__ = s;
              document.dispatchEvent(
                new CustomEvent("imagineer:frame", { detail: { frame: f, seconds: s } }),
              );
            },
            { f: frame, s: frame / fps },
          );

          const sceneError = await page!.evaluate(
            () =>
              (window as unknown as Record<string, unknown>).__IMAGINEER_ERROR__ as
                string | undefined,
          );
          if (typeof sceneError === "string" && sceneError.trim()) {
            throw new BrowserRenderError(`Scene runtime error: ${sceneError}`);
          }

          // Playwright forces compositing before returning the buffer
          const png = await page!.screenshot({ type: "png" });
          await write(png);

          options.onProgress?.({
            frame: frame + 1,
            totalFrames,
            progress: (frame + 1) / totalFrames,
          });
        }
      },
      options.signal,
    );

    if (pageErrors.length > 0) {
      throw new BrowserRenderError(
        `Scene reported page error(s): ${[...new Set(pageErrors)].slice(0, 3).join(" | ")}`,
      );
    }

    return {
      output: options.output,
      frames: totalFrames,
      durationSeconds: totalFrames / fps,
      renderMs: Math.round(performance.now() - started),
    };
  } finally {
    await page?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
