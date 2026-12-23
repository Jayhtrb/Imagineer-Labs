import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  listArtifacts,
  readArtifactData,
  copyArtifacts,
  type Artifact,
  type ArtifactWithData,
} from "./artifacts";
import {
  CLI_ANYTHING_HARNESSES,
  cliAnythingAppBinary,
  cliAnythingBinaryCandidates,
  cliAnythingHarness,
  defaultAgentWorkspaceRoot,
  defaultRepoRoot,
  type AgentStatus,
  type CliAnythingHarness,
} from "./paths";
import { resolveExecutable, runProcess, safeChildEnv } from "./process";

export interface CliAnythingStatus extends AgentStatus {
  harnessId: string;
  label: string;
  appName: string;
  binaryPath: string | null;
  appPath: string | null;
  appVersion: string | null;
  allowedGroups: readonly string[];
  notes: string;
}

export async function cliAnythingStatus(harnessId: string): Promise<CliAnythingStatus> {
  const harness = cliAnythingHarness(harnessId);
  if (!harness) {
    return {
      harnessId,
      label: harnessId,
      appName: "",
      available: false,
      reason: `Unknown CLI-Anything harness "${harnessId}".`,
      binaryPath: null,
      appPath: null,
      appVersion: null,
      allowedGroups: [],
      notes: "",
      license: "unknown",
    };
  }
  const repoRoot = defaultRepoRoot();
  const binaryPath = resolveExecutable(cliAnythingBinaryCandidates(harness, repoRoot));
  const appPath = cliAnythingAppBinary(harness);
  if (!binaryPath) {
    return {
      harnessId: harness.id,
      label: harness.label,
      appName: harness.appName,
      available: false,
      reason: `The ${harness.binaryName} harness is not installed. Run \`bash scripts/setup-batch1.sh\` or set ${harness.envBinary}.`,
      binaryPath: null,
      appPath,
      appVersion: null,
      allowedGroups: harness.allowedGroups,
      notes: harness.notes ?? "",
      license: harness.license,
    };
  }
  if (!appPath) {
    return {
      harnessId: harness.id,
      label: harness.label,
      appName: harness.appName,
      available: false,
      reason: `The ${harness.appName} application is not installed on this host.`,
      binaryPath,
      appPath: null,
      appVersion: null,
      allowedGroups: harness.allowedGroups,
      notes: harness.notes ?? "",
      license: harness.license,
    };
  }
  const probe = await runProcess({
    command: binaryPath,
    args: ["--help"],
    cwd: process.cwd(),
    env: safeChildEnv(),
    timeoutMs: 15_000,
    maxOutputBytes: 64 * 1024,
  });
  if (probe.exitCode !== 0) {
    return {
      harnessId: harness.id,
      label: harness.label,
      appName: harness.appName,
      available: false,
      reason: `The ${harness.binaryName} harness failed its --help probe: ${(probe.stderr || probe.stdout).trim().split("\n").slice(-1)[0] ?? "unknown error"}.`,
      binaryPath,
      appPath,
      appVersion: null,
      allowedGroups: harness.allowedGroups,
      notes: harness.notes ?? "",
      license: harness.license,
    };
  }
  const versionProbe = await runProcess({
    command: appPath,
    args: ["--version"],
    cwd: process.cwd(),
    env: safeChildEnv(),
    timeoutMs: 20_000,
    maxOutputBytes: 16 * 1024,
  });
  const appVersion = `${versionProbe.stdout}\n${versionProbe.stderr}`.trim().split("\n")[0] ?? null;
  return {
    harnessId: harness.id,
    label: harness.label,
    appName: harness.appName,
    available: true,
    reason: "",
    binaryPath,
    appPath,
    appVersion,
    allowedGroups: harness.allowedGroups,
    notes: harness.notes ?? "",
    license: harness.license,
    version: appVersion,
  };
}

export async function cliAnythingCatalog(): Promise<CliAnythingStatus[]> {
  const statuses: CliAnythingStatus[] = [];
  for (const harness of CLI_ANYTHING_HARNESSES) {
    statuses.push(await cliAnythingStatus(harness.id));
  }
  return statuses;
}

function isInside(root: string, candidate: string): boolean {
  const rootResolved = resolve(root);
  const candidateResolved = resolve(candidate);
  return candidateResolved === rootResolved || candidateResolved.startsWith(`${rootResolved}/`);
}

/**
 * Rejects arguments that could read or write outside the isolated workspace and
 * enforces that the first positional token is an approved harness command group.
 * This is not a sandbox for the harness itself: the harness is a trusted local
 * binary, and runs in a fresh HOME/workspace with a sanitized environment.
 */
export function validateCliAnythingArgs(args: readonly string[], workRoot: string): string[] {
  if (args.length === 0) throw new Error("At least one CLI-Anything argument is required.");
  if (args.length > 100) throw new Error("Too many CLI-Anything arguments (max 100).");
  const checked: string[] = [];
  for (const raw of args) {
    if (typeof raw !== "string") throw new Error("CLI-Anything arguments must be strings.");
    if (raw.length > 4_096) throw new Error("A CLI-Anything argument is too long.");
    if (raw.includes("\0")) throw new Error("NUL bytes are not allowed in arguments.");
    const segments = raw.split(/[\\/]+/);
    if (segments.includes("..")) throw new Error(`Path traversal is not allowed: ${raw}`);
    if (raw.startsWith("~")) throw new Error(`Home-relative paths are not allowed: ${raw}`);
    if (raw.startsWith("/")) {
      if (!isInside(workRoot, raw)) {
        throw new Error(`Absolute paths must stay inside the agent workspace: ${raw}`);
      }
    }
    checked.push(raw);
  }
  // Walk past global flags to find the command group.
  let index = 0;
  while (index < checked.length) {
    const arg = checked[index]!;
    if (arg === "--json" || arg === "--dry-run") {
      index += 1;
      continue;
    }
    if (arg === "--project") {
      index += 2;
      continue;
    }
    break;
  }
  const group = checked[index];
  if (!group || !group.startsWith("-")) {
    const harness = CLI_ANYTHING_HARNESSES[0]!;
    if (!group || !harness.allowedGroups.includes(group)) {
      throw new Error(
        `Command group "${group ?? ""}" is not in the approved CLI-Anything allowlist.`,
      );
    }
  } else if (!["--help", "--version", "--json", "--project"].includes(group)) {
    throw new Error(`Flag "${group}" is not allowed as the first CLI-Anything token.`);
  }
  return checked;
}

export interface CliAnythingRunInput {
  harness: string;
  args: string[];
  timeoutMs?: number;
  /** Caller-owned directory for the project; preserved when provided. */
  workDir?: string;
  artifactDir?: string;
  includeArtifactData?: boolean;
  signal?: AbortSignal;
  extraEnv?: Record<string, string>;
}

export interface CliAnythingResult {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  harness: string;
  app: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  command: string[];
  workspace: string | null;
  artifacts: Array<Artifact | ArtifactWithData>;
  error?: string;
}

async function prepareCliWorkspace(input: { workDir?: string }): Promise<{
  root: string;
  work: string;
  home: string;
  temporary: boolean;
}> {
  if (input.workDir) {
    const root = resolve(input.workDir);
    const work = join(root, "work");
    const home = join(root, "home");
    await mkdir(work, { recursive: true });
    await mkdir(join(home, "tmp"), { recursive: true });
    return { root, work, home, temporary: false };
  }
  const root = await mkdtemp(join(defaultAgentWorkspaceRoot(), "cli-anything-"));
  const work = join(root, "work");
  const home = join(root, "home");
  await mkdir(work, { recursive: true });
  await mkdir(join(home, "tmp"), { recursive: true });
  return { root, work, home, temporary: true };
}

function appEnv(
  harness: CliAnythingHarness,
  appPath: string,
  home: string,
): Record<string, string> {
  return {
    PATH: `${dirname(appPath)}:${dirname(appPath)}/../bin`,
    HOME: home,
    BLENDER_USER_CONFIG: join(home, ".config", "blender"),
    BLENDER_USER_SCRIPTS: join(home, ".config", "blender", "scripts"),
    ...(harness.appName === "blender" ? { IMAGINEER_BLENDER_PATH: appPath } : {}),
  };
}

async function finalizeArtifacts(
  listed: Artifact[],
  input: { artifactDir?: string; includeArtifactData?: boolean },
): Promise<Array<Artifact | ArtifactWithData>> {
  let artifacts: Array<Artifact | ArtifactWithData> = listed;
  if (input.artifactDir) artifacts = await copyArtifacts(listed, input.artifactDir);
  if (input.includeArtifactData) artifacts = await readArtifactData(artifacts);
  return artifacts;
}

export async function runCliAnything(input: CliAnythingRunInput): Promise<CliAnythingResult> {
  const harness = cliAnythingHarness(input.harness);
  if (!harness) throw new Error(`Unknown CLI-Anything harness "${input.harness}".`);
  const repoRoot = defaultRepoRoot();
  const binary = resolveExecutable(cliAnythingBinaryCandidates(harness, repoRoot));
  if (!binary) {
    throw new Error(
      `The ${harness.binaryName} harness is not installed. Run \`bash scripts/setup-batch1.sh\` or set ${harness.envBinary}.`,
    );
  }
  const appPath = cliAnythingAppBinary(harness);
  if (!appPath)
    throw new Error(`The ${harness.appName} application is not installed on this host.`);

  const workspace = await prepareCliWorkspace({ workDir: input.workDir });
  let result;
  try {
    const args = validateCliAnythingArgs(input.args, workspace.root);
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 180_000, 5_000), 60 * 60 * 1000);
    const env = safeChildEnv(
      {
        ...appEnv(harness, appPath, workspace.home),
        ...(input.extraEnv ?? {}),
      },
      workspace.home,
    );
    result = await runProcess({
      command: binary,
      args,
      cwd: workspace.work,
      env,
      timeoutMs,
      maxOutputBytes: 8 * 1024 * 1024,
      signal: input.signal,
    });

    const listed = await listArtifacts(workspace.work);
    const artifacts = await finalizeArtifacts(listed, input);
    const status = result.timedOut
      ? "timed_out"
      : result.cancelled
        ? "cancelled"
        : result.exitCode === 0
          ? "succeeded"
          : "failed";
    return {
      status,
      harness: harness.id,
      app: harness.appName,
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      durationMs: result.durationMs,
      command: [binary, ...args],
      workspace: workspace.temporary ? null : workspace.root,
      artifacts,
      ...(status !== "succeeded"
        ? {
            error:
              status === "timed_out"
                ? `CLI-Anything timed out after ${timeoutMs}ms.`
                : status === "cancelled"
                  ? "CLI-Anything execution was cancelled."
                  : `CLI-Anything exited with code ${result.exitCode ?? "unknown"}. ${result.stderr.trim().split("\n").slice(-2).join(" ")}`.trim(),
          }
        : {}),
    };
  } finally {
    if (workspace.temporary) {
      await rm(workspace.root, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export interface CliAnythingSequenceInput {
  harness: string;
  commands: string[][];
  timeoutMsPerCommand?: number;
  /** Shared workspace; commands must target the same project file. */
  workDir?: string;
  artifactDir?: string;
  includeArtifactData?: boolean;
  signal?: AbortSignal;
  extraEnv?: Record<string, string>;
}

/** Runs ordered commands in one shared workspace, stopping on the first failure. */
export async function runCliAnythingSequence(input: CliAnythingSequenceInput): Promise<
  CliAnythingResult & {
    steps: Array<{ args: string[]; exitCode: number | null; durationMs: number }>;
  }
> {
  const harness = cliAnythingHarness(input.harness);
  if (!harness) throw new Error(`Unknown CLI-Anything harness "${input.harness}".`);
  const repoRoot = defaultRepoRoot();
  const binary = resolveExecutable(cliAnythingBinaryCandidates(harness, repoRoot));
  if (!binary) {
    throw new Error(
      `The ${harness.binaryName} harness is not installed. Run \`bash scripts/setup-batch1.sh\` or set ${harness.envBinary}.`,
    );
  }
  const appPath = cliAnythingAppBinary(harness);
  if (!appPath)
    throw new Error(`The ${harness.appName} application is not installed on this host.`);
  if (input.commands.length === 0) throw new Error("At least one command is required.");
  if (input.commands.length > 20) throw new Error("Too many commands in one sequence (max 20).");

  const workspace = await prepareCliWorkspace({ workDir: input.workDir });
  const steps: Array<{ args: string[]; exitCode: number | null; durationMs: number }> = [];
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = 0;
  let durationMs = 0;
  let status: CliAnythingResult["status"] = "succeeded";
  let error: string | undefined;
  try {
    const env = safeChildEnv(
      { ...appEnv(harness, appPath, workspace.home), ...(input.extraEnv ?? {}) },
      workspace.home,
    );
    const timeoutMs = Math.min(
      Math.max(input.timeoutMsPerCommand ?? 180_000, 5_000),
      60 * 60 * 1000,
    );
    for (const rawArgs of input.commands) {
      const args = validateCliAnythingArgs(rawArgs, workspace.root);
      const step = await runProcess({
        command: binary,
        args,
        cwd: workspace.work,
        env,
        timeoutMs,
        maxOutputBytes: 8 * 1024 * 1024,
        signal: input.signal,
      });
      steps.push({ args, exitCode: step.exitCode, durationMs: step.durationMs });
      stdout += step.stdout;
      stderr += step.stderr;
      durationMs += step.durationMs;
      if (step.timedOut) {
        status = "timed_out";
        exitCode = step.exitCode;
        error = `CLI-Anything step timed out after ${timeoutMs}ms.`;
        break;
      }
      if (step.cancelled) {
        status = "cancelled";
        exitCode = step.exitCode;
        error = "CLI-Anything sequence was cancelled.";
        break;
      }
      if (step.exitCode !== 0) {
        status = "failed";
        exitCode = step.exitCode;
        error =
          `CLI-Anything step failed (exit ${step.exitCode ?? "unknown"}): ${step.stderr.trim().split("\n").slice(-2).join(" ")}`.trim();
        break;
      }
    }
    const listed = await listArtifacts(workspace.work);
    const artifacts = await finalizeArtifacts(listed, input);
    return {
      status,
      harness: harness.id,
      app: harness.appName,
      exitCode,
      stdout,
      stderr,
      durationMs,
      command: steps.flatMap((step) => [binary, ...step.args]),
      workspace: workspace.temporary ? null : workspace.root,
      artifacts,
      ...(error ? { error } : {}),
      steps,
    };
  } finally {
    if (workspace.temporary) {
      await rm(workspace.root, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export function blenderHarnessAvailable(): boolean {
  const repoRoot = defaultRepoRoot();
  const harness = CLI_ANYTHING_HARNESSES[0]!;
  return Boolean(
    resolveExecutable(cliAnythingBinaryCandidates(harness, repoRoot)) &&
    cliAnythingAppBinary(harness) &&
    existsSync(join(repoRoot ?? "", ".venv-agent", "bin", harness.binaryName)),
  );
}

export interface CliAnythingBlenderPreviewInput {
  /** Caller-owned workspace; preserved so artifacts can be persisted/cleaned by the caller. */
  workDir: string;
  width?: number;
  height?: number;
  samples?: number;
  name?: string;
  timeoutMs?: number;
  artifactDir?: string;
  includeArtifactData?: boolean;
  signal?: AbortSignal;
}

export interface CliAnythingBlenderPreviewResult {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  harness: string;
  app: string;
  exitCode: number | null;
  steps: Array<{ args: string[]; exitCode: number | null; durationMs: number }>;
  render: {
    exitCode: number | null;
    timedOut: boolean;
    cancelled: boolean;
    stdout: string;
    stderr: string;
    durationMs: number;
  };
  stdout: string;
  stderr: string;
  durationMs: number;
  workspace: string;
  artifacts: Array<Artifact | ArtifactWithData>;
  error?: string;
}

/**
 * Builds a small Blender scene with the CLI-Anything harness, asks the harness
 * for its generated bpy script (`render execute`), then runs that script with
 * headless Blender — the documented workflow in the harness's own README.
 *
 * The harness's `preview capture` command uses EEVEE/Workbench, which is broken
 * or crashes on headless macOS Intel hosts; CYCLES CPU is the portable path.
 */
export async function runCliAnythingBlenderPreview(
  input: CliAnythingBlenderPreviewInput,
): Promise<CliAnythingBlenderPreviewResult> {
  const harness = cliAnythingHarness("blender");
  if (!harness) throw new Error("The Blender CLI-Anything harness is not configured.");
  const appPath = cliAnythingAppBinary(harness);
  if (!appPath) throw new Error("Blender is not installed on this host.");
  const width = Math.max(64, Math.min(input.width ?? 480, 2048));
  const height = Math.max(64, Math.min(input.height ?? 270, 2048));
  const samples = Math.max(1, Math.min(input.samples ?? 8, 128));
  const name =
    (input.name ?? "Imagineer Scene").replace(/[^A-Za-z0-9 ._-]+/g, " ").slice(0, 60) ||
    "Imagineer Scene";
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 180_000, 10_000), 60 * 60 * 1000);
  const workRoot = resolve(input.workDir);
  await mkdir(join(workRoot, "work"), { recursive: true });
  await mkdir(join(workRoot, "home", "tmp"), { recursive: true });

  const commands: string[][] = [
    [
      "--json",
      "scene",
      "new",
      "--name",
      name,
      "--resolution-x",
      String(width),
      "--resolution-y",
      String(height),
      "--engine",
      "CYCLES",
      "--samples",
      String(samples),
      "--fps",
      "24",
      "--output",
      "scene.blend-cli.json",
    ],
    [
      "--json",
      "--project",
      "scene.blend-cli.json",
      "object",
      "add",
      "cube",
      "--name",
      "Hero",
      "--location",
      "0,0,0",
      "--scale",
      "1.4,1.4,1.4",
    ],
    [
      "--json",
      "--project",
      "scene.blend-cli.json",
      "material",
      "create",
      "--name",
      "Imagineer",
      "--color",
      "0.93,0.36,0.12,1",
    ],
    ["--json", "--project", "scene.blend-cli.json", "material", "assign", "0", "0"],
    ["--json", "--project", "scene.blend-cli.json", "light", "add", "sun", "--name", "Key"],
    [
      "--json",
      "--project",
      "scene.blend-cli.json",
      "camera",
      "add",
      "--active",
      "--name",
      "Camera",
    ],
    [
      "--json",
      "--project",
      "scene.blend-cli.json",
      "render",
      "settings",
      "--engine",
      "CYCLES",
      "--samples",
      String(samples),
    ],
    [
      "--json",
      "--project",
      "scene.blend-cli.json",
      "render",
      "execute",
      "preview.png",
      "--overwrite",
    ],
  ];
  const built = await runCliAnythingSequence({
    harness: "blender",
    commands,
    timeoutMsPerCommand: timeoutMs,
    workDir: workRoot,
    signal: input.signal,
  });
  if (built.status !== "succeeded") {
    return {
      status: built.status,
      harness: "blender",
      app: "blender",
      exitCode: built.exitCode,
      steps: built.steps,
      render: {
        exitCode: null,
        timedOut: false,
        cancelled: false,
        stdout: "",
        stderr: "",
        durationMs: 0,
      },
      stdout: built.stdout,
      stderr: built.stderr,
      durationMs: built.durationMs,
      workspace: workRoot,
      artifacts: built.artifacts,
      ...(built.error ? { error: built.error } : {}),
    };
  }
  const workDir = join(workRoot, "work");
  const homeDir = join(workRoot, "home");
  const scriptPath = join(workDir, "_render_script.py");
  const env = safeChildEnv(
    {
      PATH: `${dirname(appPath)}:${dirname(appPath)}/../bin:${process.env.PATH ?? ""}`,
      HOME: homeDir,
      BLENDER_USER_CONFIG: join(homeDir, ".config", "blender"),
      BLENDER_USER_SCRIPTS: join(homeDir, ".config", "blender", "scripts"),
    },
    homeDir,
  );
  const render = await runProcess({
    command: appPath,
    args: ["--background", "--python", scriptPath],
    cwd: workDir,
    env,
    timeoutMs,
    maxOutputBytes: 8 * 1024 * 1024,
    signal: input.signal,
  });
  const listed = await listArtifacts(workDir);
  let artifacts: Array<Artifact | ArtifactWithData> = listed;
  if (input.artifactDir) artifacts = await copyArtifacts(listed, input.artifactDir);
  if (input.includeArtifactData) artifacts = await readArtifactData(artifacts);
  const status = render.timedOut
    ? "timed_out"
    : render.cancelled
      ? "cancelled"
      : render.exitCode === 0
        ? "succeeded"
        : "failed";
  return {
    status,
    harness: "blender",
    app: "blender",
    exitCode: render.exitCode,
    steps: built.steps,
    render: {
      exitCode: render.exitCode,
      timedOut: render.timedOut,
      cancelled: render.cancelled,
      stdout: render.stdout,
      stderr: render.stderr,
      durationMs: render.durationMs,
    },
    stdout: built.stdout,
    stderr: built.stderr,
    durationMs: built.durationMs + render.durationMs,
    workspace: workRoot,
    artifacts,
    ...(status !== "succeeded"
      ? {
          error:
            status === "timed_out"
              ? `Blender render timed out after ${timeoutMs}ms.`
              : status === "cancelled"
                ? "Blender render was cancelled."
                : `Blender exited with code ${render.exitCode ?? "unknown"}. ${render.stderr.trim().split("\n").slice(-2).join(" ")}`.trim(),
        }
      : {}),
  };
}
