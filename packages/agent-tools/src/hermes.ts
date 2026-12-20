import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { listArtifacts, type Artifact, type ArtifactWithData, readArtifactData } from "./artifacts";
import {
  defaultAgentWorkspaceRoot,
  defaultRepoRoot,
  hermesBinaryCandidates,
  type AgentStatus,
} from "./paths";
import { resolveExecutable, runProcess, safeChildEnv } from "./process";

export type HermesMode = "research" | "coding" | "creative" | "automation";

export interface HermesCredentials {
  /** API Hub provider id (openai, deepseek, anthropic, gemini, …) or "custom". */
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface HermesMcpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface HermesTaskInput {
  task: string;
  mode?: HermesMode;
  credentials: HermesCredentials;
  timeoutMs?: number;
  maxTurns?: number;
  runBudgetSeconds?: number;
  toolsets?: string[];
  /** Resume a previous Hermes session (same working directory/HERMES_HOME). */
  sessionId?: string;
  /** Caller-owned workspace; when provided it is preserved for resume/artifacts. */
  workDir?: string;
  /** Copy produced files here after the run (persisted outputs). */
  artifactDir?: string;
  mcpServers?: Record<string, HermesMcpServerConfig>;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  /** stream-json requires a running Hermes gateway; text mode runs without one. */
  outputFormat?: "stream-json" | "text";
  /** Include base64 file data in results (bounded). */
  includeArtifactData?: boolean;
  /** Allow the explicit, clearly-labelled mock mode (tests only). */
  allowMock?: boolean;
}

export interface HermesToolCall {
  name: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
  durationMs?: number;
}

export interface HermesTaskResult {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  mocked: boolean;
  exitCode: number | null;
  sessionId: string | null;
  text: string;
  events: Array<Record<string, unknown>>;
  toolCalls: HermesToolCall[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
  durationMs: number;
  stdout: string;
  stderr: string;
  workspace: string | null;
  artifacts: Array<Artifact | ArtifactWithData>;
  error?: string;
  command: string[];
}

export function hermesMockEnabled(): boolean {
  return process.env.IMAGINEER_HERMES_MOCK === "1";
}

function hermesRoute(credentials: HermesCredentials): {
  provider: string;
  env: Record<string, string>;
  baseUrl?: string;
} {
  const provider = credentials.provider.toLowerCase();
  if (provider === "anthropic") {
    return { provider: "anthropic", env: { ANTHROPIC_API_KEY: credentials.apiKey } };
  }
  if (provider === "gemini") {
    return {
      provider: "gemini",
      env: {
        GEMINI_API_KEY: credentials.apiKey,
        GOOGLE_API_KEY: credentials.apiKey,
      },
    };
  }
  if (!credentials.baseUrl) {
    throw new Error("Hermes requires an OpenAI-compatible base URL for this provider.");
  }
  return {
    provider: "custom",
    env: {
      OPENAI_API_KEY: credentials.apiKey,
      OPENAI_BASE_URL: credentials.baseUrl,
    },
    baseUrl: credentials.baseUrl,
  };
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function writeHermesConfig(input: {
  model: string;
  provider: string;
  baseUrl?: string;
  mcpServers?: Record<string, HermesMcpServerConfig>;
  maxTurns?: number;
  runBudgetSeconds?: number;
}): string {
  const lines: string[] = [];
  lines.push("model:");
  lines.push(`  default: ${yamlString(input.model)}`);
  lines.push(`  provider: ${yamlString(input.provider)}`);
  if (input.baseUrl) lines.push(`  base_url: ${yamlString(input.baseUrl)}`);
  if (input.maxTurns !== undefined || input.runBudgetSeconds !== undefined) {
    lines.push("agent:");
    if (input.maxTurns !== undefined) lines.push(`  max_turns: ${Math.trunc(input.maxTurns)}`);
    if (input.runBudgetSeconds !== undefined) {
      lines.push(`  run_budget_seconds: ${Math.trunc(input.runBudgetSeconds)}`);
    }
  }
  const servers = Object.entries(input.mcpServers ?? {});
  if (servers.length > 0) {
    lines.push("mcp_servers:");
    for (const [name, server] of servers) {
      lines.push(`  ${name}:`);
      lines.push(`    command: ${yamlString(server.command)}`);
      const args = server.args ?? [];
      lines.push(`    args: [${args.map(yamlString).join(", ")}]`);
      const env = Object.entries(server.env ?? {});
      if (env.length > 0) {
        lines.push("    env:");
        for (const [key, value] of env) {
          lines.push(`      ${yamlString(key)}: ${yamlString(value)}`);
        }
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

function parseHermesJsonl(stdout: string): {
  events: Array<Record<string, unknown>>;
  textFromDeltas: string;
  result: Record<string, unknown> | null;
  sessionId: string | null;
} {
  const events: Array<Record<string, unknown>> = [];
  let textFromDeltas = "";
  let result: Record<string, unknown> | null = null;
  let sessionId: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const event = parsed as Record<string, unknown>;
    events.push(event);
    if (typeof event.session_id === "string" && event.session_id) sessionId = event.session_id;
    if (event.type === "text" && typeof event.text === "string") textFromDeltas += event.text;
    if (event.type === "result") {
      result = event;
      if (typeof event.session_id === "string" && event.session_id) sessionId = event.session_id;
    }
  }
  return { events, textFromDeltas, result, sessionId };
}

function parseToolCalls(events: Array<Record<string, unknown>>): HermesToolCall[] {
  const calls: HermesToolCall[] = [];
  for (const event of events) {
    if (event.type === "tool_use") {
      calls.push({
        name: String(event.name ?? "unknown"),
        input: event.input,
      });
    } else if (event.type === "tool_result") {
      const call = [...calls]
        .reverse()
        .find(
          (candidate) =>
            candidate.name === String(event.name ?? "unknown") && candidate.output === undefined,
        );
      if (call) {
        call.output = typeof event.output === "string" ? event.output : undefined;
        call.isError = event.is_error === true;
        call.durationMs = typeof event.duration_ms === "number" ? event.duration_ms : undefined;
      } else {
        calls.push({
          name: String(event.name ?? "unknown"),
          output: typeof event.output === "string" ? event.output : undefined,
          isError: event.is_error === true,
          durationMs: typeof event.duration_ms === "number" ? event.duration_ms : undefined,
        });
      }
    }
  }
  return calls;
}

export async function hermesStatus(): Promise<AgentStatus> {
  const repoRoot = defaultRepoRoot();
  const binary = resolveExecutable(hermesBinaryCandidates(repoRoot));
  if (!binary) {
    return {
      available: false,
      reason:
        "Hermes Agent is not installed on this host. Run `bash scripts/setup-batch1.sh` (or set IMAGINEER_HERMES_BIN).",
      license: "MIT",
      binaryPath: null,
    };
  }
  const result = await runProcess({
    command: binary,
    args: ["--version"],
    cwd: repoRoot ?? process.cwd(),
    env: safeChildEnv(),
    timeoutMs: 20_000,
    maxOutputBytes: 16_384,
  });
  const stdout = result.stdout.trim();
  const firstLine = stdout.split("\n")[0]?.trim() ?? "";
  if (result.exitCode !== 0 && !firstLine.includes("Hermes Agent")) {
    return {
      available: false,
      reason: `Hermes is present at ${binary} but \`--version\` failed: ${(firstLine || result.stderr.trim().split("\n").slice(-1)[0]) ?? "unknown error"}.`,
      license: "MIT",
      binaryPath: binary,
    };
  }
  return {
    available: true,
    reason: "",
    version: firstLine || null,
    license: "MIT",
    binaryPath: binary,
  };
}

/**
 * Runs Hermes in one-shot mode inside an isolated working directory and an
 * isolated HOME/HERMES_HOME. Provider credentials are injected only into the
 * child environment; they are never written to config, logs or the workspace.
 */
export async function runHermesTaskViaCli(input: HermesTaskInput): Promise<HermesTaskResult> {
  const started = Date.now();
  const mode = input.mode ?? "automation";
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 150_000, 5_000), 60 * 60 * 1000);
  const mock = input.allowMock === true && hermesMockEnabled();
  if (mock) {
    return {
      status: "succeeded",
      mocked: true,
      exitCode: 0,
      sessionId: "mock-hermes-session",
      text: `[MOCK Hermes] ${mode} task accepted: ${input.task.slice(0, 200)}`,
      events: [{ type: "result", mocked: true }],
      toolCalls: [],
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      durationMs: Date.now() - started,
      stdout: "",
      stderr: "",
      workspace: null,
      artifacts: [],
      command: ["hermes", "--mock"],
    };
  }

  const repoRoot = defaultRepoRoot();
  const binary = resolveExecutable(hermesBinaryCandidates(repoRoot));
  if (!binary) {
    throw new Error(
      "Hermes Agent is not installed on this host. Run `bash scripts/setup-batch1.sh` or set IMAGINEER_HERMES_BIN.",
    );
  }
  if (!input.task.trim()) throw new Error("A Hermes task prompt is required.");

  const route = hermesRoute(input.credentials);
  const workspaceRoot = defaultAgentWorkspaceRoot();
  const workRoot = input.workDir
    ? resolve(input.workDir)
    : await mkdtemp(join(workspaceRoot, "hermes-"));
  const workDir = join(workRoot, "work");
  const homeDir = join(workRoot, "home");
  const hermesHome = join(homeDir, ".hermes");
  const promptPath = join(workRoot, ".task.md");
  const configPath = join(hermesHome, "config.yaml");
  await mkdir(workDir, { recursive: true });
  await mkdir(join(homeDir, "tmp"), { recursive: true });
  await mkdir(hermesHome, { recursive: true });
  await writeFile(promptPath, input.task, "utf8");
  await writeFile(
    configPath,
    writeHermesConfig({
      model: input.credentials.model,
      provider: route.provider,
      baseUrl: route.baseUrl,
      mcpServers: input.mcpServers,
      maxTurns: input.maxTurns,
      runBudgetSeconds: input.runBudgetSeconds,
    }),
    "utf8",
  );

  const streamJson = (input.outputFormat ?? "stream-json") === "stream-json";
  const args = [
    "chat",
    "--query-file",
    promptPath,
    "--oneshot",
    "--quiet",
    ...(streamJson ? ["--format", "stream-json"] : []),
    "--source",
    "tool",
    "--provider",
    route.provider,
    "-m",
    input.credentials.model,
  ];
  if (input.sessionId) args.push("--resume", input.sessionId);
  const toolsets =
    input.toolsets ??
    (process.env.IMAGINEER_HERMES_TOOLSETS
      ? process.env.IMAGINEER_HERMES_TOOLSETS.split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined);
  if (toolsets && toolsets.length > 0) args.push("-t", toolsets.join(","));

  // HTTPS proxy pass-through only (an HTTP_PROXY makes Hermes' turn request
  // use an HTTP proxy route and fail; HTTPS_PROXY is safe for the provider API).
  const proxyEnv: Record<string, string> = {};
  for (const key of [
    "HTTPS_PROXY",
    "https_proxy",
    "NO_PROXY",
    "no_proxy",
    "ALL_PROXY",
    "all_proxy",
  ]) {
    if (process.env[key]) proxyEnv[key] = process.env[key] as string;
  }
  const env = safeChildEnv(
    {
      HERMES_HOME: hermesHome,
      ...route.env,
      ...proxyEnv,
      ...(input.extraEnv ?? {}),
    },
    homeDir,
  );

  // Hermes delegates model calls to a local gateway process. Start an isolated
  // foreground gateway for this HERMES_HOME (no launchd/systemd install), wait
  // for gateway_state.json to report running, run the one-shot turn, then stop it.
  let gatewayError: string | null = null;
  let gatewayChild: ChildProcess | null = null;
  if (process.env.IMAGINEER_HERMES_GATEWAY !== "off") {
    let gatewayLog = "";
    gatewayChild = spawn(binary, ["gateway", "run", "--force", "--quiet"], {
      cwd: workDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    gatewayChild.stderr?.on("data", (chunk: Buffer) => {
      if (gatewayLog.length < 4000) gatewayLog += chunk.toString("utf8");
    });
    const statePath = join(hermesHome, "gateway_state.json");
    const deadline = Date.now() + 45_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (input.signal?.aborted) break;
      if (gatewayChild.exitCode !== null) break;
      try {
        const state = JSON.parse(await readFile(statePath, "utf8")) as { gateway_state?: string };
        if (state.gateway_state === "running" || state.gateway_state === "ready") {
          ready = true;
          break;
        }
      } catch {
        // not written yet
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (!ready) {
      gatewayError =
        gatewayChild.exitCode !== null
          ? `Hermes gateway exited with code ${gatewayChild.exitCode}: ${gatewayLog.trim().split("\n").slice(-2).join(" ")}`
          : "Hermes gateway did not become ready within 45s.";
      gatewayError = gatewayError.slice(0, 600);
      try {
        gatewayChild.kill("SIGTERM");
      } catch {
        // already exited
      }
      gatewayChild = null;
    }
  }

  let result;
  if (gatewayError) {
    result = {
      command: binary,
      args,
      exitCode: 1,
      signal: null,
      timedOut: false,
      cancelled: false,
      stdout: "",
      stderr: gatewayError,
      stdoutTruncated: false,
      stderrTruncated: false,
      durationMs: 0,
    };
  } else {
    try {
      result = await runProcess({
        command: binary,
        args,
        cwd: workDir,
        env,
        timeoutMs,
        maxOutputBytes: 8 * 1024 * 1024,
        signal: input.signal,
      });
    } finally {
      if (gatewayChild) {
        try {
          gatewayChild.kill("SIGTERM");
        } catch {
          // already exited
        }
        await new Promise((resolve) => setTimeout(resolve, 800));
        if (gatewayChild.exitCode === null) {
          try {
            gatewayChild.kill("SIGKILL");
          } catch {
            // already exited
          }
        }
      }
    }
  }

  const parsed = parseHermesJsonl(result.stdout);
  const payload = parsed.result ?? {};
  const resultText = typeof payload.text === "string" ? payload.text : "";
  const text = streamJson
    ? resultText ||
      parsed.textFromDeltas ||
      (parsed.events.length === 0 ? result.stdout.trim() : "")
    : result.stdout.trim();
  const sessionFromStderr = /^session_id:\s*(\S+)\s*$/m.exec(result.stderr)?.[1] ?? null;
  const tokens = (
    payload.tokens && typeof payload.tokens === "object" ? payload.tokens : {}
  ) as Record<string, unknown>;
  const usage = {
    inputTokens: Number(tokens.input ?? 0) || 0,
    outputTokens: Number(tokens.output ?? 0) || 0,
    totalTokens: Number(tokens.total ?? 0) || 0,
    cacheReadTokens: Number(tokens.cache_read ?? 0) || 0,
    cacheWriteTokens: Number(tokens.cache_write ?? 0) || 0,
  };
  const payloadError = typeof payload.error === "string" ? payload.error : undefined;
  const resultExitCode =
    typeof payload.exit_code === "number" ? payload.exit_code : result.exitCode;
  const failed =
    result.timedOut ||
    result.cancelled ||
    resultExitCode !== 0 ||
    payloadError !== undefined ||
    gatewayError !== null;

  // Collect artifacts from the working directory before any cleanup.
  const listed = await listArtifacts(workDir);
  let artifacts: Array<Artifact | ArtifactWithData> = listed;
  if (input.artifactDir) {
    const { copyArtifacts } = await import("./artifacts");
    artifacts = await copyArtifacts(listed, input.artifactDir);
  }
  if (input.includeArtifactData) {
    artifacts = await readArtifactData(artifacts);
  }

  const cleanup = !input.workDir;
  if (cleanup) {
    await rm(workRoot, { recursive: true, force: true }).catch(() => undefined);
  }

  return {
    status: result.timedOut
      ? "timed_out"
      : result.cancelled
        ? "cancelled"
        : failed
          ? "failed"
          : "succeeded",
    mocked: false,
    exitCode: resultExitCode,
    sessionId: parsed.sessionId ?? sessionFromStderr,
    text,
    events: parsed.events.slice(-200),
    toolCalls: parseToolCalls(parsed.events),
    usage,
    durationMs: result.durationMs,
    stdout: result.stdout,
    stderr: result.stderr,
    workspace: cleanup ? null : workRoot,
    artifacts,
    ...(gatewayError
      ? { error: gatewayError }
      : payloadError
        ? { error: payloadError }
        : failed
          ? {
              error: result.timedOut
                ? `Hermes timed out after ${timeoutMs}ms.`
                : result.cancelled
                  ? "Hermes execution was cancelled."
                  : `Hermes exited with code ${resultExitCode ?? "unknown"}. ${result.stderr.trim().split("\n").slice(-2).join(" ")}`.trim(),
            }
          : {}),
    command: [binary, ...args],
  };
}

/** Reads a text file from the run workspace (used for artifact previews). */
export async function readWorkspaceText(
  workspaceDir: string,
  relativePath: string,
): Promise<string> {
  const absolute = resolve(workspaceDir, relativePath);
  if (!absolute.startsWith(resolve(workspaceDir))) {
    throw new Error("Artifact path escapes the workspace.");
  }
  if (!existsSync(absolute)) throw new Error("Artifact not found.");
  return await readFile(absolute, "utf8");
}

export function hermesDefaultWorkspaceRoot(): string {
  return defaultAgentWorkspaceRoot() || tmpdir();
}
