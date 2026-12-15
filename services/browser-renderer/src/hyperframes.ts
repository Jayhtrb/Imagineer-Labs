import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config";

export interface HyperframesRenderOptions {
  html: string;
  workDir: string;
  output: string;
  fps: number;
  config: Config;
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
}

export class HyperframesRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HyperframesRenderError";
  }
}

function resolveBin(config: Config): { command: string; argsPrefix: string[] } {
  const configured = config.HYPERFRAMES_BIN?.trim();
  const candidates = [
    configured,
    join(process.cwd(), "node_modules", "hyperframes", "bin", "hyperframes.mjs"),
    "hyperframes",
  ].filter((v): v is string => Boolean(v));
  for (const candidate of candidates) {
    if (candidate === "hyperframes" || existsSync(candidate)) {
      if (/\.(?:mjs|cjs|js)$/.test(candidate)) {
        return { command: process.execPath, argsPrefix: [candidate] };
      }
      return { command: candidate, argsPrefix: [] };
    }
  }
  return { command: "hyperframes", argsPrefix: [] };
}

function killTree(child: ReturnType<typeof spawn>, signal: NodeJS.Signals): void {
  if (child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to the direct child when process groups are unavailable.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Already gone.
  }
}

/**
 * Renders a self-contained HyperFrames composition with the official CLI in a
 * isolated subprocess. The worker's Supabase credentials are intentionally NOT
 * inherited by the renderer: only a minimal PATH/HOME/TMPDIR and HyperFrames
 * paths are passed.
 */
export function renderHyperframes(options: HyperframesRenderOptions): Promise<{
  output: string;
  renderMs: number;
}> {
  const { config } = options;
  return new Promise((resolve, reject) => {
    let settled = false;
    const started = performance.now();
    const projectDir = join(options.workDir, "project");
    const home = join(options.workDir, "home");
    const tmp = join(options.workDir, "tmp");
    const output = options.output;
    void (async () => {
      await mkdir(projectDir, { recursive: true });
      await mkdir(home, { recursive: true });
      await mkdir(tmp, { recursive: true });
      await writeFile(join(projectDir, "index.html"), options.html, "utf8");

      const { command, argsPrefix } = resolveBin(config);
      const args = [
        ...argsPrefix,
        "render",
        ".",
        "--output",
        output,
        "--fps",
        String(options.fps),
        "--workers",
        "1",
        "--no-wait",
        "--no-browser-gpu",
        "--quality",
        "looks",
        "--quiet",
        "--refuse-outside-files",
      ];
      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: home,
        TMPDIR: tmp,
        CI: "1",
        HYPERFRAMES_NO_TELEMETRY: "1",
        DO_NOT_TRACK: "1",
        HYPERFRAMES_FFMPEG_PATH: config.FFMPEG_PATH,
        HYPERFRAMES_FFPROBE_PATH:
          config.FFPROBE_PATH ?? process.env.FFPROBE_PATH ?? "ffprobe",
        PRODUCER_RESTRICT_PAGE_NETWORK: "true",
        ...(config.HYPERFRAMES_BROWSER_PATH
          ? { HYPERFRAMES_BROWSER_PATH: config.HYPERFRAMES_BROWSER_PATH }
          : {}),
      };

      let stderr = "";
      let stdout = "";
      let timedOut = false;
      let canceled = false;
      const child = spawn(command, args, {
        cwd: projectDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        reject(error);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child, "SIGTERM");
        setTimeout(() => killTree(child, "SIGKILL"), 2000);
      }, config.RENDER_TIMEOUT_MS);
      const onAbort = () => {
        canceled = true;
        killTree(child, "SIGTERM");
        setTimeout(() => killTree(child, "SIGKILL"), 2000);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      options.onProgress?.(0.05);
      child.stdout.on("data", (chunk: Buffer) => {
        stdout = (stdout + chunk.toString()).slice(-4000);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-4000);
      });
      child.on("error", (error) => {
        fail(
          new HyperframesRenderError(
            `Could not start HyperFrames (${command}): ${error.message}`,
          ),
        );
      });
      child.on("close", (code) => {
        if (settled) return;
        if (canceled || options.signal?.aborted) {
          fail(new HyperframesRenderError("HyperFrames render canceled."));
          return;
        }
        if (timedOut) {
          fail(
            new HyperframesRenderError(
              `HyperFrames render timed out after ${Math.round(config.RENDER_TIMEOUT_MS / 1000)}s.`,
            ),
          );
          return;
        }
        if (code !== 0) {
          const detail = (stderr || stdout).trim().split("\n").slice(-6).join(" | ");
          fail(
            new HyperframesRenderError(
              `HyperFrames render exited with code ${code}${detail ? `: ${detail}` : ""}`,
            ),
          );
          return;
        }
        options.onProgress?.(0.98);
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        resolve({ output, renderMs: Math.round(performance.now() - started) });
      });
    })().catch((error) => {
      if (!settled) {
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}
