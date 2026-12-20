import { createServer, type Server } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import {
  BrowserRenderError,
  buildFfmpegArgs,
  encode,
  launchIsolatedBrowser,
  type BrowserRenderProgress,
} from "./render";

/**
 * Explainer Video rendering (doorlessai/explainer-video, MIT).
 *
 * The 132 vendored styles are standalone ES-module documents that expose
 * `window.READY`, `window.seekTo(seconds)` and `window.DUR` in capture mode.
 * During one render job this module serves the vendored runtime over a
 * loopback HTTP server, loads the selected style in the same isolated Chromium
 * used for browser scenes and streams per-frame screenshots to FFmpeg.
 */

export interface ExplainerSceneSpec {
  styleId: string;
  aspect: "16:9" | "9:16";
  durationSeconds?: number;
}

const STYLE_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

/** Extracts the explainer marker document queued by buildSceneHtml(). */
export function parseExplainerSpec(html: string): ExplainerSceneSpec | null {
  const match =
    /<script id="imagineer-explainer-spec" type="application\/json">([\s\S]*?)<\/script>/i.exec(
      html,
    );
  if (!match) return null;
  try {
    const raw = JSON.parse(match[1] ?? "") as Record<string, unknown>;
    if (typeof raw.styleId !== "string" || !STYLE_ID_RE.test(raw.styleId)) return null;
    return {
      styleId: raw.styleId,
      aspect: raw.aspect === "9:16" ? "9:16" : "16:9",
      ...(typeof raw.durationSeconds === "number" && raw.durationSeconds > 0
        ? { durationSeconds: raw.durationSeconds }
        : {}),
    };
  } catch {
    return null;
  }
}

export function explainerVideoRoot(): string {
  const candidates = [
    process.env.EXPLAINER_VIDEO_ROOT?.trim(),
    process.env.IMAGINEER_REPO_ROOT?.trim()
      ? join(
          process.env.IMAGINEER_REPO_ROOT!.trim(),
          "apps",
          "web",
          "vendor",
          "batch2",
          "explainer-video",
        )
      : undefined,
    join(process.cwd(), "vendor", "batch2", "explainer-video"),
    join(process.cwd(), "..", "vendor", "batch2", "explainer-video"),
    join(process.cwd(), "..", "..", "apps", "web", "vendor", "batch2", "explainer-video"),
    join(process.cwd(), "..", "..", "vendor", "batch2", "explainer-video"),
    resolve(
      fileURLToPath(new URL(".", import.meta.url)),
      "..",
      "..",
      "..",
      "apps",
      "web",
      "vendor",
      "batch2",
      "explainer-video",
    ),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "styles"))) return resolve(candidate);
  }
  throw new Error(
    `Explainer Video styles are not vendored (looked in ${candidates.join(", ")}). ` +
      "Run scripts/batch2/vendor-engines.sh or set EXPLAINER_VIDEO_ROOT.",
  );
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const ALLOWED_PREFIXES = ["styles/", "core/runtime/", "node_modules/three/"];

/** Serves exactly the vendored Explainer Video files over 127.0.0.1. */
function startVendorServer(root: string): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    try {
      const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      let pathname = decodeURIComponent(requestUrl.pathname);
      if (pathname === "/") {
        res.writeHead(404).end("Not found");
        return;
      }
      pathname = pathname.replace(/^\/+/, "");
      if (!ALLOWED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
        res.writeHead(404).end("Not found");
        return;
      }
      const target = resolve(root, pathname);
      const rootWithSep = root.endsWith(sep) ? root : root + sep;
      if (!target.startsWith(rootWithSep)) {
        res.writeHead(404).end("Not found");
        return;
      }
      let stats;
      try {
        stats = statSync(target);
      } catch {
        res.writeHead(404).end("Not found");
        return;
      }
      if (!stats.isFile()) {
        res.writeHead(404).end("Not found");
        return;
      }
      res.writeHead(200, {
        "content-type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      createReadStream(target).pipe(res);
    } catch {
      res.writeHead(400).end("Bad request");
    }
  });
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Explainer Video static server did not bind a TCP port."));
        return;
      }
      resolvePromise({ server, port: address.port });
    });
  });
}

export interface ExplainerRenderOptions {
  spec: ExplainerSceneSpec;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  output: string;
  ffmpegPath?: string;
  chromiumPath?: string;
  signal?: AbortSignal;
  onProgress?: (progress: BrowserRenderProgress) => void;
  singleProcess?: boolean;
  readyTimeoutMs?: number;
}

export interface ExplainerRenderResult {
  output: string;
  frames: number;
  durationSeconds: number;
  renderMs: number;
  demoDurationSeconds: number;
  styleId: string;
}

/** Renders one Explainer Video style to H.264 using the isolated browser. */
export async function renderExplainerScene(
  options: ExplainerRenderOptions,
): Promise<ExplainerRenderResult> {
  const started = performance.now();
  const root = explainerVideoRoot();
  const styleDir = join(root, "styles", options.spec.styleId, "demo", "index.html");
  if (!existsSync(styleDir)) {
    throw new BrowserRenderError(
      `Explainer Video style "${options.spec.styleId}" is not vendored.`,
    );
  }
  const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const chromiumPath =
    options.chromiumPath ??
    process.env.CHROMIUM_PATH ??
    "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
  const totalFrames = options.durationInFrames;
  const ffmpegArgs = buildFfmpegArgs({
    width: options.width,
    height: options.height,
    fps: options.fps,
    durationInFrames: totalFrames,
    output: options.output,
  });

  const { server, port } = await startVendorServer(root);
  let browser: Browser | null = null;
  let page: import("playwright").Page | null = null;
  const pageErrors: string[] = [];
  try {
    browser = await launchIsolatedBrowser({
      chromiumPath,
      singleProcess: options.singleProcess ?? process.env.BROWSER_RENDER_SINGLE_PROCESS === "1",
    });
    const context = await browser.newContext({
      viewport: { width: options.width, height: options.height },
      serviceWorkers: "block",
      deviceScaleFactor: 1,
    });
    const origin = `http://127.0.0.1:${port}`;
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (
        url.startsWith(origin) ||
        url.startsWith("data:") ||
        url.startsWith("blob:") ||
        url.startsWith("about:")
      ) {
        return route.continue();
      }
      return route.abort("blockedbyclient");
    });
    page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") pageErrors.push(message.text());
    });
    const demoUrl = `${origin}/styles/${options.spec.styleId}/demo/index.html?aspect=${encodeURIComponent(
      options.spec.aspect,
    )}&capture=1`;
    await page.goto(demoUrl, { waitUntil: "load", timeout: 30_000 });
    await page.waitForFunction(
      () => {
        const w = window as unknown as Record<string, unknown>;
        return w.READY === true && typeof w.seekTo === "function";
      },
      undefined,
      { timeout: options.readyTimeoutMs ?? 25_000 },
    );
    const demoDuration = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return typeof w.DUR === "number" && w.DUR > 0 ? w.DUR : 0;
    });
    if (demoDuration <= 0) {
      throw new BrowserRenderError(
        `Explainer Video style "${options.spec.styleId}" did not expose a positive DUR.`,
      );
    }
    const seek = async (seconds: number) => {
      await page!.evaluate((value: number) => {
        (window as unknown as { seekTo(t: number): void }).seekTo(value);
      }, seconds);
    };
    // Ensure the first frame is rendered before piping starts.
    await seek(0);
    await encode(
      ffmpegPath,
      ffmpegArgs,
      async (write) => {
        for (let frame = 0; frame < totalFrames; frame++) {
          if (options.signal?.aborted) throw new BrowserRenderError("Render canceled.");
          const seconds = frame / options.fps;
          // Loop the style demo when the production scene is longer than the demo.
          const target = seconds >= demoDuration ? seconds % demoDuration : seconds;
          await seek(target);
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
        `Explainer Video scene reported page error(s): ${[...new Set(pageErrors)].slice(0, 3).join(" | ")}`,
      );
    }
    return {
      output: options.output,
      frames: totalFrames,
      durationSeconds: totalFrames / options.fps,
      renderMs: Math.round(performance.now() - started),
      demoDurationSeconds: demoDuration,
      styleId: options.spec.styleId,
    };
  } finally {
    await page?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  }
}
