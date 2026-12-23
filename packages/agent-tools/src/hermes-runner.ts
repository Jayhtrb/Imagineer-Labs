import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  listArtifacts,
  readArtifactData,
  copyArtifacts,
  type Artifact,
  type ArtifactWithData,
} from "./artifacts";
import {
  hermesMockEnabled,
  type HermesCredentials,
  type HermesMcpServerConfig,
  type HermesTaskInput,
  type HermesTaskResult,
  type HermesToolCall,
} from "./hermes";
import { defaultAgentWorkspaceRoot, defaultRepoRoot, hermesBinaryCandidates } from "./paths";
import { resolveExecutable, runProcess, safeChildEnv } from "./process";

/**
 * Direct Hermes Agent runner (default backend).
 *
 * Invokes Hermes's own `AIAgent` in-process through its installed Python
 * environment instead of the CLI gateway. This avoids requiring launchd/systemd
 * and keeps each run isolated: fresh workspace + HOME + HERMES_HOME, sanitized
 * env, provider key injected via env only. The task is answered using Hermes's
 * own toolsets, skills, memory, subagents and MCP configuration.
 */

function yamlString(value: string): string {
  return JSON.stringify(value);
}

interface HermesRoute {
  providerName: string;
  env: Record<string, string>;
  baseUrl?: string;
  custom: boolean;
}

function routeFor(credentials: HermesCredentials): HermesRoute {
  const provider = credentials.provider.toLowerCase();
  if (provider === "anthropic") {
    return {
      providerName: "anthropic",
      env: { ANTHROPIC_API_KEY: credentials.apiKey },
      custom: false,
    };
  }
  if (provider === "gemini") {
    return {
      providerName: "gemini",
      env: { GEMINI_API_KEY: credentials.apiKey, GOOGLE_API_KEY: credentials.apiKey },
      custom: false,
    };
  }
  if (!credentials.baseUrl) {
    throw new Error("Hermes requires an OpenAI-compatible base URL for this provider.");
  }
  return {
    providerName: "imagineer",
    env: { OPENAI_API_KEY: credentials.apiKey, OPENAI_BASE_URL: credentials.baseUrl },
    baseUrl: credentials.baseUrl,
    custom: true,
  };
}

function writeConfig(input: {
  model: string;
  route: HermesRoute;
  caBundle: string | null;
  maxTurns?: number;
  runBudgetSeconds?: number;
  mcpServers?: Record<string, HermesMcpServerConfig>;
}): string {
  const lines: string[] = [];
  lines.push("model:");
  lines.push(`  default: ${yamlString(input.model)}`);
  lines.push(`  provider: ${yamlString(input.route.providerName)}`);
  if (input.route.custom) {
    lines.push("providers:");
    lines.push("  imagineer:");
    lines.push(`    base_url: ${yamlString(input.route.baseUrl ?? "")}`);
    lines.push('    key_env: "OPENAI_API_KEY"');
    if (input.caBundle) lines.push(`    ssl_ca_cert: ${yamlString(input.caBundle)}`);
  }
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
      lines.push(`    args: [${(server.args ?? []).map(yamlString).join(", ")}]`);
      const env = Object.entries(server.env ?? {});
      if (env.length > 0) {
        lines.push("    env:");
        for (const [key, value] of env)
          lines.push(`      ${yamlString(key)}: ${yamlString(value)}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

function findCertifiBundle(pythonBinary: string): string | null {
  const override = process.env.IMAGINEER_HERMES_CA_BUNDLE;
  if (override && existsSync(override)) return resolve(override);
  const envRoot = resolve(dirname(pythonBinary), "..");
  const libDir = join(envRoot, "lib");
  try {
    for (const name of readdirSync(libDir)) {
      if (!name.startsWith("python")) continue;
      const candidate = join(libDir, name, "site-packages", "certifi", "cacert.pem");
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // not a virtualenv layout; fall back to the platform trust store
  }
  return null;
}

function findPython(binary: string, repoRoot: string | null): string | null {
  const candidates: string[] = [];
  if (process.env.IMAGINEER_HERMES_PYTHON) candidates.push(process.env.IMAGINEER_HERMES_PYTHON);
  const sibling = join(dirname(binary), "python");
  candidates.push(sibling);
  if (repoRoot) {
    candidates.push(
      join(repoRoot, ".tools", "hermes", ".venv", "bin", "python"),
      join(repoRoot, ".tools", "hermes", "venv", "bin", "python"),
    );
  }
  return resolveExecutable(candidates);
}

function parseRunnerJson(stdout: string): Record<string, unknown> | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // keep looking for the final structured line
    }
  }
  return null;
}

function toolCallsFrom(events: unknown): HermesToolCall[] {
  if (!Array.isArray(events)) return [];
  const calls: HermesToolCall[] = [];
  for (const raw of events) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (item.event === "tool.started") {
      calls.push({
        name: String(item.name ?? "unknown"),
        input: item.input,
      });
    } else if (item.event === "tool.completed") {
      const call = [...calls]
        .reverse()
        .find(
          (candidate) =>
            candidate.name === String(item.name ?? "unknown") && candidate.output === undefined,
        );
      if (call) {
        call.output = typeof item.output === "string" ? item.output : undefined;
        call.isError = item.is_error === true;
        call.durationMs = typeof item.duration_ms === "number" ? item.duration_ms : undefined;
      } else {
        calls.push({
          name: String(item.name ?? "unknown"),
          output: typeof item.output === "string" ? item.output : undefined,
          isError: item.is_error === true,
          durationMs: typeof item.duration_ms === "number" ? item.duration_ms : undefined,
        });
      }
    }
  }
  return calls;
}

export async function runHermesTask(input: HermesTaskInput): Promise<HermesTaskResult> {
  const started = Date.now();
  const mode = input.mode ?? "automation";
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 150_000, 5_000), 60 * 60 * 1000);
  if (input.allowMock === true && hermesMockEnabled()) {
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
  const python = findPython(binary, repoRoot);
  if (!python) {
    throw new Error(
      "The Hermes Python environment could not be found. Set IMAGINEER_HERMES_PYTHON or run scripts/setup-batch1.sh.",
    );
  }
  const runnerPath = process.env.IMAGINEER_HERMES_RUNNER
    ? resolve(process.env.IMAGINEER_HERMES_RUNNER)
    : repoRoot
      ? join(repoRoot, "packages", "agent-tools", "python", "hermes_runner.py")
      : null;
  if (!runnerPath || !existsSync(runnerPath)) {
    throw new Error(
      "The Hermes runner script (packages/agent-tools/python/hermes_runner.py) is missing.",
    );
  }
  if (!input.task.trim()) throw new Error("A Hermes task prompt is required.");

  const route = routeFor(input.credentials);
  const caBundle = findCertifiBundle(python);
  const workspaceRoot = defaultAgentWorkspaceRoot();
  const workRoot = input.workDir
    ? resolve(input.workDir)
    : await mkdtemp(join(workspaceRoot, "hermes-"));
  const workDir = join(workRoot, "work");
  const homeDir = join(workRoot, "home");
  const hermesHome = join(homeDir, ".hermes");
  const promptPath = join(workRoot, ".task.md");
  await mkdir(workDir, { recursive: true });
  await mkdir(join(homeDir, "tmp"), { recursive: true });
  await mkdir(hermesHome, { recursive: true });
  // tsx (used by the MCP bridge) keeps per-run IPC pipes in TMPDIR; stale pipes
  // from a previous run in a reused workspace cause EADDRINUSE. Clear them.
  try {
    for (const entry of await readdir(join(homeDir, "tmp"))) {
      if (entry.startsWith("tsx-")) {
        await rm(join(homeDir, "tmp", entry), { recursive: true, force: true });
      }
    }
  } catch {
    // no tmp dir yet
  }
  await writeFile(promptPath, input.task, "utf8");

  const baseToolsets =
    input.toolsets ??
    (process.env.IMAGINEER_HERMES_TOOLSETS
      ? process.env.IMAGINEER_HERMES_TOOLSETS.split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      : ["file", "web", "skills", "memory", "delegation"]);
  const mcpToolsets = Object.keys(input.mcpServers ?? {}).map((name) => `mcp-${name}`);
  const toolsets = [...new Set([...baseToolsets, ...mcpToolsets])];
  const maxTurns = input.maxTurns ?? (Number(process.env.IMAGINEER_HERMES_MAX_TURNS) || 12);
  const runBudgetSeconds =
    input.runBudgetSeconds ??
    (Number(process.env.IMAGINEER_HERMES_RUN_BUDGET_SECONDS) || undefined);
  await writeFile(
    join(hermesHome, "config.yaml"),
    writeConfig({
      model: input.credentials.model,
      route,
      caBundle,
      maxTurns,
      runBudgetSeconds,
      mcpServers: input.mcpServers,
    }),
    "utf8",
  );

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
      // Keep TMPDIR short: tsx IPC sockets live under TMPDIR and fail on long
      // workspace paths (Unix socket path limit, reported as EADDRINUSE).
      TMPDIR: tmpdir(),
      TEMP: tmpdir(),
      TMP: tmpdir(),
      IMAGINEER_HERMES_MODEL: input.credentials.model,
      IMAGINEER_HERMES_TOOLSETS_JSON: JSON.stringify(toolsets),
      IMAGINEER_HERMES_MCP_TOOLSETS_JSON: JSON.stringify(mcpToolsets),
      IMAGINEER_HERMES_MAX_TURNS: String(maxTurns),
      ...(input.sessionId ? { IMAGINEER_HERMES_SESSION_ID: input.sessionId } : {}),
      ...route.env,
      ...proxyEnv,
      ...(input.extraEnv ?? {}),
    },
    homeDir,
  );

  const result = await runProcess({
    command: python,
    args: [runnerPath, promptPath],
    cwd: workDir,
    env,
    timeoutMs,
    maxOutputBytes: 8 * 1024 * 1024,
    signal: input.signal,
  });
  const payload = parseRunnerJson(result.stdout) ?? {};
  const text = typeof payload.final_response === "string" ? payload.final_response : "";
  const inputTokens = Number(payload.input_tokens ?? 0) || 0;
  const outputTokens = Number(payload.output_tokens ?? 0) || 0;
  const payloadError =
    typeof payload.error === "string" && payload.error ? payload.error : undefined;
  const parsedFailed =
    payload.ok === false || payloadError !== undefined || payload.failed === true;
  const failed = result.timedOut || result.cancelled || result.exitCode !== 0 || parsedFailed;
  const sessionFromStderr = /^session_id:\s*(\S+)\s*$/m.exec(result.stderr)?.[1] ?? null;

  const listed = await listArtifacts(workDir);
  let artifacts: Array<Artifact | ArtifactWithData> = listed;
  if (input.artifactDir) artifacts = await copyArtifacts(listed, input.artifactDir);
  if (input.includeArtifactData) artifacts = await readArtifactData(artifacts);

  const cleanup = !input.workDir;
  if (cleanup) await rm(workRoot, { recursive: true, force: true }).catch(() => undefined);

  return {
    status: result.timedOut
      ? "timed_out"
      : result.cancelled
        ? "cancelled"
        : failed
          ? "failed"
          : "succeeded",
    mocked: false,
    exitCode: result.exitCode,
    sessionId:
      (typeof payload.session_id === "string" && payload.session_id) || sessionFromStderr || null,
    text,
    events: Array.isArray(payload.tool_events)
      ? (payload.tool_events as Array<Record<string, unknown>>).slice(-200)
      : [],
    toolCalls: toolCallsFrom(payload.tool_events),
    usage: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      cacheReadTokens: Number(payload.cache_read_tokens ?? 0) || 0,
      cacheWriteTokens: Number(payload.cache_write_tokens ?? 0) || 0,
    },
    durationMs: result.durationMs,
    stdout: result.stdout,
    stderr: result.stderr,
    workspace: cleanup ? null : workRoot,
    artifacts,
    ...(payloadError
      ? { error: payloadError }
      : failed
        ? {
            error: result.timedOut
              ? `Hermes timed out after ${timeoutMs}ms.`
              : result.cancelled
                ? "Hermes execution was cancelled."
                : `Hermes exited with code ${result.exitCode ?? "unknown"}. ${result.stderr.trim().split("\n").slice(-2).join(" ")}`.trim(),
          }
        : {}),
    command: [python, runnerPath, promptPath],
  };
}

export function hermesRunnerWorkspaceRoot(): string {
  return defaultAgentWorkspaceRoot() || tmpdir();
}
