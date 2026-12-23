import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { defaultRepoRoot, type AgentStatus } from "./paths";
import { resolveExecutable, runProcess, safeChildEnv, type ProcessResult } from "./process";

/**
 * Rigby2D adapter (MIT OR Apache-2.0, © 2026 jaisurya-dev-art).
 *
 * Drives the official Rigby2D CLI from the vendored source
 * (vendor/batch2/rigby2d) inside an isolated workspace. The capability surface
 * is the CLI/MCP tool set (inspect, validate, rig/pose edits, export) and the
 * official sprite-sheet + skeleton exporters. `render` for video additionally
 * needs Playwright installed in the Rigby2D folder (optional); sprite sheets,
 * atlas packing and skeleton exports need no npm install.
 */

export const RIGBY2D_ALLOWED_COMMANDS = [
  "inspect",
  "rig",
  "animation",
  "pose",
  "validate",
  "convert",
  "export",
  "run",
  "render",
  "tools",
  "call",
] as const;

export type Rigby2dCommand = (typeof RIGBY2D_ALLOWED_COMMANDS)[number];

export interface Rigby2dStatus extends AgentStatus {
  vendoredRoot: string | null;
  cliPath: string | null;
  nodePath: string;
  nodeVersion: string;
  nodeSupported: boolean;
  ffmpegPath: string | null;
  /** True when the optional `rigby render` (Playwright + FFmpeg) path is installed. */
  videoRenderAvailable: boolean;
  /** True when the package exports include sprite sheets/skeleton export (always true when CLI available). */
  spriteExportAvailable: boolean;
}

export function rigby2dRoot(): string | null {
  const override = process.env.IMAGINEER_RIGBY2D_ROOT?.trim();
  if (override) {
    const resolved = resolve(override);
    return existsSync(join(resolved, "bin", "rigby.js")) ? resolved : null;
  }
  const repoRoot = defaultRepoRoot();
  const candidates = [
    repoRoot ? join(repoRoot, "vendor", "batch2", "rigby2d") : null,
    join(process.cwd(), "vendor", "batch2", "rigby2d"),
    join(process.cwd(), "..", "..", "vendor", "batch2", "rigby2d"),
    join(process.cwd(), "..", "vendor", "batch2", "rigby2d"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "bin", "rigby.js"))) return resolve(candidate);
  }
  return null;
}

export function rigby2dCliPath(): string | null {
  const root = rigby2dRoot();
  return root ? join(root, "bin", "rigby.js") : null;
}

function nodeMajor(version: string): number {
  const match = /^v?(\d+)/.exec(version.trim());
  return match ? Number(match[1]) : 0;
}

interface NodeProbe {
  nodePath: string;
  nodeVersion: string;
  ok: boolean;
  error?: string;
}

/**
 * Node 26 on this host crashes the Rigby2D CLI with `std::bad_alloc` before it
 * can print help. Resolve and probe a Node >= 20 binary that actually runs the
 * CLI, preferring RIGBY2D_NODE then nvm-installed versions 20/22/24, then the
 * current process executable.
 */
function rigby2dNodeCandidates(): string[] {
  const candidates: string[] = [];
  const explicit = process.env.RIGBY2D_NODE?.trim() || process.env.IMAGINEER_RIGBY2D_NODE?.trim();
  if (explicit) candidates.push(explicit);
  const nvmRoot = join(homedir(), ".nvm", "versions", "node");
  try {
    const all = readdirSync(nvmRoot).filter((name) => /^v(?:20|22|24)\./.test(name));
    const priority = (name: string) =>
      name.startsWith("v22.") ? 0 : name.startsWith("v20.") ? 1 : 2;
    const versions = all.sort((a, b) => priority(a) - priority(b) || b.localeCompare(a));
    for (const version of versions) candidates.push(join(nvmRoot, version, "bin", "node"));
  } catch {
    // nvm not installed.
  }
  candidates.push(process.execPath);
  candidates.push("/usr/local/bin/node", "/opt/homebrew/bin/node", "/usr/bin/node");
  return [...new Set(candidates)].filter((candidate) => existsSync(candidate));
}

const nodeProbeCache = new Map<string, Promise<NodeProbe>>();

function probeRigby2dNode(cli: string, nodePath: string): Promise<NodeProbe> {
  const key = `${cli}::${nodePath}`;
  const cached = nodeProbeCache.get(key);
  if (cached) return cached;
  const promise = (async (): Promise<NodeProbe> => {
    const versionProbe = await runProcess({
      command: nodePath,
      args: ["--version"],
      cwd: process.cwd(),
      env: safeChildEnv(),
      timeoutMs: 10_000,
      maxOutputBytes: 16_384,
    });
    const nodeVersion = versionProbe.stdout.trim() || "unknown";
    if (versionProbe.exitCode !== 0 || nodeMajor(nodeVersion) < 20) {
      return {
        nodePath,
        nodeVersion,
        ok: false,
        error: `requires Node >= 20 (found ${nodeVersion})`,
      };
    }
    const help = await runProcess({
      command: nodePath,
      args: [cli, "--help"],
      cwd: process.cwd(),
      env: safeChildEnv(),
      timeoutMs: 20_000,
      maxOutputBytes: 64_384,
    });
    if (help.exitCode === 0 && help.stdout.includes("Rigby2D")) {
      return { nodePath, nodeVersion, ok: true };
    }
    const detail = (help.stderr || help.stdout)
      .trim()
      .split("\n")
      .slice(-2)
      .join(" ")
      .slice(0, 240);
    return {
      nodePath,
      nodeVersion,
      ok: false,
      error: detail || `CLI exited with code ${help.exitCode}`,
    };
  })();
  nodeProbeCache.set(key, promise);
  return promise;
}

const resolvedNodeCache = new Map<string, Promise<NodeProbe>>();

async function resolveRigby2dNode(cli: string): Promise<NodeProbe> {
  const cached = resolvedNodeCache.get(cli);
  if (cached) return cached;
  const promise = (async () => {
    let last: NodeProbe = {
      nodePath: process.execPath,
      nodeVersion: process.version,
      ok: false,
      error: "no compatible Node binary found",
    };
    for (const candidate of rigby2dNodeCandidates()) {
      const probe = await probeRigby2dNode(cli, candidate);
      last = probe;
      if (probe.ok) return probe;
    }
    return last;
  })();
  resolvedNodeCache.set(cli, promise);
  return promise;
}

export async function rigby2dStatus(): Promise<Rigby2dStatus> {
  const root = rigby2dRoot();
  const cli = root ? join(root, "bin", "rigby.js") : null;
  const ffmpegPath = resolveExecutable(["ffmpeg"]);
  const playwrightInstalled = root ? existsSync(join(root, "node_modules", "playwright")) : false;
  if (!root || !cli) {
    return {
      license: "MIT OR Apache-2.0 — Rigby2D © 2026 jaisurya-dev-art",
      version: "0.6.2",
      vendoredRoot: root,
      cliPath: cli,
      nodePath: process.execPath,
      nodeVersion: process.version,
      nodeSupported: false,
      ffmpegPath,
      videoRenderAvailable: false,
      spriteExportAvailable: false,
      available: false,
      reason:
        "Rigby2D is not vendored on this worker host (expected vendor/batch2/rigby2d or IMAGINEER_RIGBY2D_ROOT).",
      binaryPath: null,
    };
  }
  const node = await resolveRigby2dNode(cli);
  const base: Omit<Rigby2dStatus, "available" | "reason"> = {
    license: "MIT OR Apache-2.0 — Rigby2D © 2026 jaisurya-dev-art",
    version: "0.6.2",
    vendoredRoot: root,
    cliPath: cli,
    nodePath: node.nodePath,
    nodeVersion: node.nodeVersion,
    nodeSupported: node.ok,
    ffmpegPath,
    videoRenderAvailable: Boolean(ffmpegPath && playwrightInstalled),
    spriteExportAvailable: Boolean(cli),
  };
  if (!node.ok) {
    return {
      ...base,
      available: false,
      reason: `Rigby2D CLI could not start on any available Node binary (${node.error ?? "unknown error"}). Set RIGBY2D_NODE to a Node 20/22/24 binary.`,
      binaryPath: cli,
    };
  }
  return {
    ...base,
    available: true,
    reason:
      "Rigby2D CLI available (inspect/rig/animate via MCP tools, sprite-sheet and skeleton exports)." +
      (base.videoRenderAvailable
        ? " Video render (Playwright + FFmpeg) is installed."
        : " Video render (`rigby render`) is optional and not installed; use sprite-sheet export or install Playwright in vendor/batch2/rigby2d."),
    binaryPath: cli,
  };
}

/** Rejects any argument that would point outside the isolated workspace. */
export function assertRigby2dArgsInsideWorkspace(args: readonly string[], workDir: string): void {
  const root = resolve(workDir);
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  for (const arg of args) {
    if (arg.startsWith("-")) continue;
    // Candidate path-like arguments: absolute POSIX paths, Windows drive paths,
    // or any token containing a path separator / parent traversal.
    const looksLikePath =
      /^(?:\/|[A-Za-z]:[\\/])/.test(arg) ||
      arg.includes("/") ||
      arg.includes("\\") ||
      arg.includes("..");
    if (!looksLikePath) continue;
    if (/^[a-z]+:\/\//i.test(arg)) {
      throw new Error("Rigby2D arguments cannot reference URLs; use workspace paths only.");
    }
    const target = resolve(root, arg);
    if (target !== root && !target.startsWith(rootWithSep)) {
      throw new Error(`Rigby2D argument "${arg}" escapes the isolated workspace.`);
    }
  }
}

export interface Rigby2dRunInput {
  command: Rigby2dCommand;
  args?: readonly string[];
  workDir: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

export type Rigby2dRunResult = ProcessResult & {
  command: string;
  parsedJson: unknown;
};

/** Runs one allowlisted Rigby2D CLI command inside the isolated workspace. */
export async function runRigby2d(input: Rigby2dRunInput): Promise<Rigby2dRunResult> {
  const cli = rigby2dCliPath();
  if (!cli) {
    throw new Error("Rigby2D CLI is not available (vendor/batch2/rigby2d/bin/rigby.js missing).");
  }
  if (!(RIGBY2D_ALLOWED_COMMANDS as readonly string[]).includes(input.command)) {
    throw new Error(`Rigby2D command "${input.command}" is not allowlisted.`);
  }
  const args = input.args ?? [];
  assertRigby2dArgsInsideWorkspace(args, input.workDir);
  const root = rigby2dRoot();
  const node = await resolveRigby2dNode(cli);
  if (!node.ok) {
    throw new Error(
      `Rigby2D CLI could not start on any available Node binary (${node.error ?? "unknown error"}). Set RIGBY2D_NODE to a Node 20/22/24 binary.`,
    );
  }
  const env = safeChildEnv(
    {
      NODE_NO_WARNINGS: "1",
      ...(root ? { RIGBY2D_ROOT: root } : {}),
    },
    input.workDir,
  );
  const result = await runProcess({
    command: node.nodePath,
    args: [cli, input.command, ...args],
    cwd: input.workDir,
    env,
    timeoutMs: input.timeoutMs ?? 120_000,
    maxOutputBytes: input.maxOutputBytes ?? 2 * 1024 * 1024,
    signal: input.signal,
  });
  let parsedJson: unknown = null;
  const jsonLine = result.stdout.trim();
  if (jsonLine.startsWith("{") || jsonLine.startsWith("[")) {
    try {
      parsedJson = JSON.parse(jsonLine);
    } catch {
      parsedJson = null;
    }
  }
  return { ...result, command: input.command, parsedJson };
}
