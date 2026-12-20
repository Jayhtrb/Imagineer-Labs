import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

/**
 * Bounded subprocess execution for agent/tool backends.
 *
 * No shell is ever involved: callers pass an executable and an argument array.
 * Output is capped so a noisy child cannot exhaust worker memory, and every
 * run has a wall-clock deadline plus cooperative cancellation.
 */

export interface ProcessInput {
  command: string;
  args?: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  /** Bytes written to stdin (used for MCP-style helpers). */
  stdin?: string;
}

export interface ProcessResult {
  command: string;
  args: string[];
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
}

function appendCapped(
  chunks: Buffer[],
  chunk: Buffer,
  currentBytes: number,
  maxBytes: number,
): { bytes: number; truncated: boolean } {
  if (currentBytes >= maxBytes) return { bytes: currentBytes, truncated: true };
  const remaining = maxBytes - currentBytes;
  if (chunk.length <= remaining) {
    chunks.push(chunk);
    return { bytes: currentBytes + chunk.length, truncated: false };
  }
  chunks.push(chunk.subarray(0, remaining));
  return { bytes: maxBytes, truncated: true };
}

export async function runProcess(input: ProcessInput): Promise<ProcessResult> {
  const args = [...(input.args ?? [])];
  const maxBytes = Math.max(4_096, input.maxOutputBytes ?? 4 * 1024 * 1024);
  const started = Date.now();

  return await new Promise<ProcessResult>((resolvePromise) => {
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    let timer: NodeJS.Timeout | undefined = undefined;
    let child: ChildProcess;

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      input.signal?.removeEventListener("abort", onAbort);
      resolvePromise({
        command: input.command,
        args,
        exitCode,
        signal,
        timedOut,
        cancelled,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        stdoutTruncated,
        stderrTruncated,
        durationMs: Date.now() - started,
      });
    };

    const terminate = () => {
      if (settled || !child || child.killed) return;
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // already gone
        }
      }, 2_000);
      killTimer.unref?.();
    };

    const onAbort = () => {
      cancelled = true;
      terminate();
    };

    try {
      child = spawn(input.command, args, {
        cwd: input.cwd,
        env: input.env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      resolvePromise({
        command: input.command,
        args,
        exitCode: null,
        signal: null,
        timedOut: false,
        cancelled: false,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        stdoutTruncated: false,
        stderrTruncated: false,
        durationMs: Date.now() - started,
      });
      return;
    }

    if (input.signal) {
      if (input.signal.aborted) onAbort();
      else input.signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(
      () => {
        timedOut = true;
        terminate();
      },
      Math.max(100, input.timeoutMs),
    );

    child.stdout?.on("data", (chunk: Buffer) => {
      const next = appendCapped(stdoutChunks, chunk, stdoutBytes, maxBytes);
      stdoutBytes = next.bytes;
      stdoutTruncated = stdoutTruncated || next.truncated;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const next = appendCapped(stderrChunks, chunk, stderrBytes, maxBytes);
      stderrBytes = next.bytes;
      stderrTruncated = stderrTruncated || next.truncated;
    });

    child.on("error", (error) => {
      if (stderrChunks.length === 0) {
        stderrChunks.push(Buffer.from(error.message));
      }
      finish(null, null);
    });
    child.on("close", (code, signal) => {
      finish(code, signal);
    });

    if (input.stdin !== undefined) {
      child.stdin?.end(input.stdin);
    } else {
      child.stdin?.end();
    }
  });
}

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolves an executable from explicit candidates, then PATH. Never uses a shell. */
export function resolveExecutable(
  candidates: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const pathEntries = (env.PATH ?? "")
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate.includes("/") || candidate.includes("\\")) {
      const absolute = resolve(candidate);
      if (isExecutable(absolute)) return absolute;
      continue;
    }
    for (const directory of pathEntries) {
      const absolute = join(directory, candidate);
      if (isExecutable(absolute)) return absolute;
    }
  }
  return null;
}

export function findRepoRoot(start: string = process.cwd()): string | null {
  let current = resolve(start);
  for (let depth = 0; depth < 10; depth += 1) {
    if (existsSync(join(current, "pnpm-workspace.yaml"))) return current;
    const parent = resolve(current, "..");
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** Environment for untrusted children: no service keys, no provider keys unless explicitly passed. */
export function safeChildEnv(
  extra: Record<string, string | undefined> = {},
  home?: string,
): NodeJS.ProcessEnv {
  const basePath = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";
  const inheritedPath = process.env.PATH ?? "";
  const env: Record<string, string | undefined> = {
    PATH: inheritedPath ? `${inheritedPath}:${basePath}` : basePath,
    LANG: process.env.LANG ?? "C.UTF-8",
    LC_ALL: process.env.LC_ALL ?? "C.UTF-8",
    TZ: process.env.TZ ?? "UTC",
  };
  if (home) {
    env.HOME = home;
    env.TMPDIR = join(home, "tmp");
    env.TEMP = env.TMPDIR;
    env.TMP = env.TMPDIR;
    env.XDG_CONFIG_HOME = join(home, ".config");
    env.XDG_DATA_HOME = join(home, ".local", "share");
    env.XDG_CACHE_HOME = join(home, ".cache");
    env.XDG_STATE_HOME = join(home, ".local", "state");
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) env[key] = value;
  }
  return env as NodeJS.ProcessEnv;
}
