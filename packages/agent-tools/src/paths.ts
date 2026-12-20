import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findRepoRoot, resolveExecutable } from "./process";

export interface AgentStatus {
  available: boolean;
  reason: string;
  version?: string | null;
  license?: string;
  binaryPath?: string | null;
  platform?: string;
}

/** Repository root (contains pnpm-workspace.yaml); IMAGINEER_REPO_ROOT overrides discovery. */
export function defaultRepoRoot(): string | null {
  if (process.env.IMAGINEER_REPO_ROOT) return resolve(process.env.IMAGINEER_REPO_ROOT);
  // Connector-spawned MCP servers start in a temp cwd; derive the repo from the
  // bridge script path when the worker passes it.
  if (process.env.BATCH1_BRIDGE_SCRIPT) {
    return resolve(process.env.BATCH1_BRIDGE_SCRIPT, "..", "..", "..");
  }
  return findRepoRoot(process.cwd());
}

export function hermesBinaryCandidates(repoRoot: string | null): string[] {
  const candidates: string[] = [];
  if (process.env.IMAGINEER_HERMES_BIN) candidates.push(process.env.IMAGINEER_HERMES_BIN);
  if (repoRoot) {
    candidates.push(
      join(repoRoot, ".tools", "hermes", ".venv", "bin", "hermes"),
      join(repoRoot, ".tools", "hermes", "venv", "bin", "hermes"),
      join(repoRoot, ".tools", "hermes", "bin", "hermes"),
    );
  }
  candidates.push("hermes");
  return candidates;
}

/** Root for isolated per-job workspaces. Created on demand (gitignored under .tools). */
export function defaultAgentWorkspaceRoot(): string {
  const override = process.env.IMAGINEER_AGENT_WORKSPACE_ROOT;
  const root = override
    ? resolve(override)
    : join(defaultRepoRoot() ?? tmpdir(), ".tools", "agent-workspaces");
  try {
    mkdirSync(root, { recursive: true });
  } catch {
    // Fall back to the OS temp dir if the workspace root is not writable.
    const fallback = join(tmpdir(), "imagineer-agent-workspaces");
    mkdirSync(fallback, { recursive: true });
    return fallback;
  }
  return root;
}

export interface CliAnythingHarness {
  id: string;
  label: string;
  binaryName: string;
  envBinary: string;
  license: string;
  appName: string;
  appCandidates?: string[];
  envApp?: string;
  /** Command groups / commands accepted by the harness CLI. */
  allowedGroups: readonly string[];
  /** Command groups that can execute arbitrary Blender Python? None today. */
  notes?: string;
}

export const CLI_ANYTHING_HARNESSES: readonly CliAnythingHarness[] = [
  {
    id: "blender",
    label: "Blender",
    binaryName: "cli-anything-blender",
    envBinary: "IMAGINEER_CLI_ANYTHING_BLENDER_BIN",
    appName: "blender",
    appCandidates: ["/usr/local/bin/blender", "/opt/homebrew/bin/blender", "blender"],
    envApp: "IMAGINEER_BLENDER_BIN",
    license: "CLI-Anything repo: Apache-2.0; blender harness setup.py declares MIT",
    allowedGroups: [
      "--help",
      "--version",
      "--json",
      "--project",
      "scene",
      "object",
      "material",
      "modifier",
      "camera",
      "light",
      "animation",
      "render",
      "preview",
      "session",
      "repl",
    ],
    notes:
      "Stateful JSON scene CLI; render execute invokes `blender --background --python`. Blender >= 4.2 required.",
  },
];

export function cliAnythingHarness(id: string): CliAnythingHarness | null {
  return CLI_ANYTHING_HARNESSES.find((harness) => harness.id === id) ?? null;
}

export function cliAnythingBinaryCandidates(
  harness: CliAnythingHarness,
  repoRoot: string | null,
): string[] {
  const candidates: string[] = [];
  const envBinary = process.env[harness.envBinary];
  if (envBinary) candidates.push(envBinary);
  if (repoRoot) candidates.push(join(repoRoot, ".venv-agent", "bin", harness.binaryName));
  candidates.push(harness.binaryName);
  return candidates;
}

export function cliAnythingAppBinary(harness: CliAnythingHarness): string | null {
  const candidates = [
    ...(harness.envApp ? [process.env[harness.envApp]] : []),
    ...(harness.appCandidates ?? []),
  ].filter((candidate): candidate is string => Boolean(candidate));
  return resolveExecutable(candidates);
}

export function bakuBinaryCandidates(repoRoot: string | null): string[] {
  const candidates: string[] = [];
  if (process.env.IMAGINEER_BAKU_BIN) candidates.push(process.env.IMAGINEER_BAKU_BIN);
  if (repoRoot) candidates.push(join(repoRoot, ".tools", "baku", "current", "bin", "ba"));
  candidates.push("ba");
  return candidates;
}
