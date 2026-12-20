import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { arch, platform } from "node:os";
import {
  listArtifacts,
  readArtifactData,
  copyArtifacts,
  type Artifact,
  type ArtifactWithData,
} from "./artifacts";
import {
  bakuBinaryCandidates,
  defaultAgentWorkspaceRoot,
  defaultRepoRoot,
  type AgentStatus,
} from "./paths";
import { resolveExecutable, runProcess, safeChildEnv } from "./process";

/** Commands we allow through the Imagineer adapter. */
export const BAKU_COMMANDS = [
  "session.open",
  "session.reset",
  "session.save",
  "session.list",
  "session.shutdown",
  "session.info",
  "session.ping",
  "script.run",
  "render.frame",
  "render.sequence",
  "render.contact_sheet",
  "job.wait",
  "job.cancel",
  "job.list",
  "job.status",
  "snapshot.save",
  "snapshot.restore",
  "snapshot.diff",
] as const;

export type BakuCommand = (typeof BAKU_COMMANDS)[number];

export interface BakuStatus extends AgentStatus {
  platformSupported: boolean;
  runtimeSupported: string;
  gpuNote: string;
}

export function bakuPlatform(): { supported: boolean; label: string } {
  const os = platform();
  const cpu = arch();
  if (os === "linux" && cpu === "x64") return { supported: true, label: "linux-x64" };
  if (os === "darwin" && cpu === "arm64") return { supported: true, label: "darwin-arm64" };
  if (os === "win32" && cpu === "x64") return { supported: true, label: "windows-x64" };
  return { supported: false, label: `${os}-${cpu}` };
}

export async function bakuStatus(): Promise<BakuStatus> {
  const repoRoot = defaultRepoRoot();
  const host = bakuPlatform();
  const binary = resolveExecutable(bakuBinaryCandidates(repoRoot));
  const gpuNote =
    "CPU previews run in a CPU-only editor process; EEVEE/Workbench/GPU Cycles use isolated render workers (default gpu_slots=2, max_gpu_sessions=3). Set BAKU_GPU=0 / device CPU for CPU-only.";
  if (!binary) {
    return {
      available: false,
      reason: host.supported
        ? "Baku is not installed on this host. Install the signed release (https://anoma.ly/release/baku/cli/stable/install, set BAKU_PREFIX/BAKU_INSTALL) or set IMAGINEER_BAKU_BIN."
        : `Baku has no build for ${host.label}. It supports Linux x86_64, macOS Apple Silicon and Windows x64. Use a Linux/Apple-Silicon worker or the optional Baku MCP service.`,
      license: "GPL-3.0-or-later (external process; not vendored)",
      binaryPath: null,
      platformSupported: host.supported,
      runtimeSupported: "Linux x86_64, macOS Apple Silicon, Windows x64",
      gpuNote,
    };
  }
  const probe = await runProcess({
    command: binary,
    args: ["--version"],
    cwd: process.cwd(),
    env: safeChildEnv({ BAKU_RUNTIME_DIR: join(defaultAgentWorkspaceRoot(), "baku-probe") }),
    timeoutMs: 20_000,
    maxOutputBytes: 16_384,
  });
  const output = `${probe.stdout}\n${probe.stderr}`.trim();
  if (probe.exitCode !== 0) {
    return {
      available: false,
      reason: `Baku is present at ${binary} but its --version probe failed: ${output.split("\n")[0] ?? "unknown error"}.`,
      license: "GPL-3.0-or-later",
      binaryPath: binary,
      platformSupported: host.supported,
      runtimeSupported: "Linux x86_64, macOS Apple Silicon, Windows x64",
      gpuNote,
    };
  }
  return {
    available: true,
    reason: "",
    version: output.split("\n")[0]?.trim() ?? null,
    license: "GPL-3.0-or-later",
    binaryPath: binary,
    platformSupported: host.supported,
    runtimeSupported: "Linux x86_64, macOS Apple Silicon, Windows x64",
    gpuNote,
  };
}

const PATH_PARAMS = new Set([
  "path",
  "out_dir",
  "encode_mp4",
  "audio",
  "root",
  "file",
  "reference",
  "out",
  "bundle",
  "source",
  "target",
]);

function pathValueInsideWorkspace(value: string, workRoot: string): string {
  if (value.startsWith("~")) throw new Error("Home-relative paths are not allowed.");
  if (value.includes("\0")) throw new Error("NUL bytes are not allowed.");
  const resolved = resolve(workRoot, value);
  const rootResolved = resolve(workRoot);
  if (resolved !== rootResolved && !resolved.startsWith(`${rootResolved}/`)) {
    throw new Error(`Baku path must stay inside the isolated workspace: ${value}`);
  }
  return resolved;
}

function paramsToArgs(
  command: BakuCommand,
  params: Record<string, unknown>,
  workRoot: string,
): string[] {
  const args: string[] = [];
  for (const [rawKey, rawValue] of Object.entries(params)) {
    if (!/^[a-z][a-z0-9_]{0,48}$/.test(rawKey)) {
      throw new Error(`Invalid Baku parameter name: ${rawKey}`);
    }
    if (rawValue === undefined || rawValue === null) continue;
    if (rawValue === false) continue;
    const key = `--${rawKey}`;
    if (rawValue === true) {
      args.push(key);
      continue;
    }
    if (PATH_PARAMS.has(rawKey) && typeof rawValue === "string") {
      args.push(key, pathValueInsideWorkspace(rawValue, workRoot));
      continue;
    }
    if (typeof rawValue === "string") {
      if (rawValue.includes("\0")) throw new Error("NUL bytes are not allowed.");
      if (rawValue.length > 400_000) throw new Error(`Baku parameter ${rawKey} is too large.`);
      args.push(key, rawValue);
      continue;
    }
    if (typeof rawValue === "number" || typeof rawValue === "boolean") {
      args.push(key, String(rawValue));
      continue;
    }
    if (typeof rawValue === "object") {
      const serialized = JSON.stringify(rawValue);
      if (serialized.length > 400_000) throw new Error(`Baku parameter ${rawKey} is too large.`);
      args.push(key, serialized);
      continue;
    }
  }
  return args;
}

export interface BakuRunInput {
  command: BakuCommand;
  params?: Record<string, unknown>;
  /** Session id used by Baku for incremental edits/previews. */
  session?: string;
  timeoutMs?: number;
  /** Caller-owned persistent workspace (daemon/session survives across calls). */
  workDir?: string;
  artifactDir?: string;
  includeArtifactData?: boolean;
  signal?: AbortSignal;
  extraEnv?: Record<string, string>;
}

export interface BakuResult {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  command: BakuCommand;
  session: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  parsed: unknown;
  durationMs: number;
  commandLine: string[];
  workspace: string | null;
  artifacts: Array<Artifact | ArtifactWithData>;
  error?: string;
}

export function bakuSessionName(value: string | undefined): string {
  const session =
    value ?? `imagineer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(session)) {
    throw new Error(
      "Baku session names use letters, digits, dots, underscores and hyphens (max 64 chars).",
    );
  }
  return session;
}

async function prepareBakuWorkspace(workDir?: string): Promise<{
  root: string;
  work: string;
  home: string;
  runtime: string;
  temporary: boolean;
}> {
  if (workDir) {
    const root = resolve(workDir);
    const work = join(root, "work");
    const home = join(root, "home");
    const runtime = join(root, "baku-runtime");
    await mkdir(work, { recursive: true });
    await mkdir(join(home, "tmp"), { recursive: true });
    await mkdir(runtime, { recursive: true });
    return { root, work, home, runtime, temporary: false };
  }
  const root = await mkdtemp(join(defaultAgentWorkspaceRoot(), "baku-"));
  const work = join(root, "work");
  const home = join(root, "home");
  const runtime = join(root, "baku-runtime");
  await mkdir(work, { recursive: true });
  await mkdir(join(home, "tmp"), { recursive: true });
  await mkdir(runtime, { recursive: true });
  return { root, work, home, runtime, temporary: true };
}

/**
 * Invokes the externally installed `ba` binary. Baku is GPL-3.0-or-later and is
 * never vendored/linked here: this is a separate-process adapter exchanging argv
 * and files. The active session lives in an isolated runtime dir under the
 * workspace so a warm daemon/session can be reused across iterative calls.
 */
export async function runBaku(input: BakuRunInput): Promise<BakuResult> {
  if (!(BAKU_COMMANDS as readonly string[]).includes(input.command)) {
    throw new Error(`Baku command "${input.command}" is not in the approved allowlist.`);
  }
  const repoRoot = defaultRepoRoot();
  const binary = resolveExecutable(bakuBinaryCandidates(repoRoot));
  if (!binary) {
    const host = bakuPlatform();
    throw new Error(
      host.supported
        ? "Baku is not installed on this host. Set IMAGINEER_BAKU_BIN or install the signed release."
        : `Baku is unavailable on ${host.label}: only Linux x86_64, macOS Apple Silicon and Windows x64 builds exist.`,
    );
  }
  const session = bakuSessionName(input.session);
  const workspace = await prepareBakuWorkspace(input.workDir);
  try {
    const params = input.params ?? {};
    const args = [
      "--session",
      session,
      ...(input.command === "session.list" ? [] : []),
      input.command,
      ...paramsToArgs(input.command, params, workspace.work),
    ];
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 300_000, 5_000), 60 * 60 * 1000);
    const env = safeChildEnv(
      {
        HOME: workspace.home,
        BAKU_RUNTIME_DIR: workspace.runtime,
        BAKU_SESSION: session,
        BAKU_GPU: process.env.IMAGINEER_BAKU_GPU ?? "0",
        ...(input.extraEnv ?? {}),
      },
      workspace.home,
    );
    env.PATH = `${dirname(binary)}:${env.PATH ?? ""}`;
    const result = await runProcess({
      command: binary,
      args,
      cwd: workspace.work,
      env,
      timeoutMs,
      maxOutputBytes: 16 * 1024 * 1024,
      signal: input.signal,
    });
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(result.stdout.trim() || "null");
    } catch {
      parsed = null;
    }
    const listed = await listArtifacts(workspace.work);
    let artifacts: Array<Artifact | ArtifactWithData> = listed;
    if (input.artifactDir) artifacts = await copyArtifacts(listed, input.artifactDir);
    if (input.includeArtifactData) artifacts = await readArtifactData(artifacts);
    const status = result.timedOut
      ? "timed_out"
      : result.cancelled
        ? "cancelled"
        : result.exitCode === 0
          ? "succeeded"
          : "failed";
    return {
      status,
      command: input.command,
      session,
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      parsed,
      durationMs: result.durationMs,
      commandLine: [binary, ...args],
      workspace: workspace.temporary ? null : workspace.root,
      artifacts,
      ...(status !== "succeeded"
        ? {
            error:
              status === "timed_out"
                ? `Baku command timed out after ${timeoutMs}ms.`
                : status === "cancelled"
                  ? "Baku command was cancelled."
                  : `Baku exited with code ${result.exitCode ?? "unknown"}. ${result.stderr.trim().split("\n").slice(-2).join(" ")}`.trim(),
          }
        : {}),
    };
  } finally {
    if (workspace.temporary) {
      await rm(workspace.root, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
