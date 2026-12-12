import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkerConfig } from "./config";
import type { Log } from "./worker";

/**
 * Connectors: user-registered MCP servers executed by the trusted worker.
 *
 * The web app never spawns processes. Admins enqueue `discover`/`call` jobs;
 * this loop claims one, connects to the MCP server (stdio or streamable HTTP),
 * runs the tool and stores text/binary outputs. Binary outputs are uploaded to
 * the private `connectors` bucket and later imported into the asset library.
 *
 * SECURITY: a stdio connector can run arbitrary commands on this host. Access
 * is admin-only in the database; this process is already trusted with the
 * service-role key. Do not enable connectors on an untrusted host.
 */

export const CONNECTORS_BUCKET = "connectors";

const MAX_FILES = 10;
const MAX_TEXT_CHARS = 100_000;

interface ConnectorRow {
  id: string;
  workspace_id: string;
  name: string;
  kind: "mcp_stdio" | "mcp_http";
  config: Record<string, unknown>;
  enabled: boolean;
  status: string;
}

interface JobRow {
  id: string;
  workspace_id: string;
  connector_id: string;
  kind: "discover" | "call";
  tool_name: string | null;
  arguments: Record<string, unknown>;
}

interface McpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

interface StoredFile {
  path: string;
  mimeType: string;
  name: string;
}

interface JobResult {
  text: string;
  images: StoredFile[];
  files: StoredFile[];
  isError: boolean;
  durationMs: number;
}

/** Replaces `${ENV:NAME}` placeholders from the worker environment. */
export function resolveEnvPlaceholders(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{ENV:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => env[name] ?? "");
}

export function resolveStdioConfig(
  config: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
): { command: string; args: string[]; env: Record<string, string> } {
  const command =
    typeof config.command === "string" ? resolveEnvPlaceholders(config.command, env) : "";
  if (!command) throw new Error("The connector has no command configured.");
  const args = Array.isArray(config.args)
    ? config.args
        .filter((arg): arg is string => typeof arg === "string")
        .map((arg) => resolveEnvPlaceholders(arg, env))
    : [];
  const resolvedEnv: Record<string, string> = {};
  if (config.env && typeof config.env === "object") {
    for (const [key, raw] of Object.entries(config.env as Record<string, unknown>)) {
      if (typeof raw === "string") resolvedEnv[key] = resolveEnvPlaceholders(raw, env);
    }
  }
  return { command, args, env: resolvedEnv };
}

export function resolveHttpConfig(
  config: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
): { url: URL; headers: Record<string, string> } {
  const raw = typeof config.url === "string" ? resolveEnvPlaceholders(config.url, env) : "";
  if (!raw) throw new Error("The connector has no URL configured.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("The connector URL is invalid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The connector URL must be http(s).");
  }
  const headers: Record<string, string> = {};
  if (config.headers && typeof config.headers === "object") {
    for (const [key, value] of Object.entries(config.headers as Record<string, unknown>)) {
      if (typeof value === "string") headers[key] = resolveEnvPlaceholders(value, env);
    }
  }
  return { url, headers };
}

/** Compacts MCP tool definitions to bounded, UI-friendly records. */
export function compactTools(
  tools: McpTool[],
): Array<{ name: string; description: string; inputSchema: unknown }> {
  return tools.slice(0, 200).map((tool) => ({
    name: String(tool.name).slice(0, 200),
    description: (tool.description ?? "").slice(0, 600),
    inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
  }));
}

function extensionFor(mimeType: string): string {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "video/mp4") return "mp4";
  if (mimeType === "video/webm") return "webm";
  if (mimeType === "model/gltf-binary") return "glb";
  return "bin";
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 900);
}

async function connect(
  connector: ConnectorRow,
  config: WorkerConfig,
  workDir: string,
): Promise<Client> {
  const client = new Client(
    { name: "imagineer-connector-runner", version: "1.0.0" },
    { capabilities: {} },
  );
  if (connector.kind === "mcp_stdio") {
    const stdio = resolveStdioConfig(connector.config, process.env);
    const transport = new StdioClientTransport({
      command: stdio.command,
      args: stdio.args,
      env: { ...(process.env as Record<string, string>), ...stdio.env },
      cwd: workDir,
      stderr: "inherit",
    });
    await client.connect(transport);
    return client;
  }
  const http = resolveHttpConfig(connector.config, process.env);
  const transport = new StreamableHTTPClientTransport(http.url, {
    requestInit: { headers: http.headers },
  });
  await client.connect(transport);
  return client;
}

async function storeBinary(
  db: SupabaseClient,
  job: JobRow,
  bytes: Buffer,
  mimeType: string,
  index: number,
  kind: "image" | "file",
): Promise<StoredFile | null> {
  if (bytes.length === 0 || bytes.length > 12 * 1024 * 1024) return null;
  const extension = extensionFor(mimeType);
  const name = `${kind === "image" ? "image" : "file"}-${index}.${extension}`;
  const path = `${job.workspace_id}/${job.id}/${name}`;
  const { error } = await db.storage
    .from(CONNECTORS_BUCKET)
    .upload(path, bytes, { contentType: mimeType, upsert: true });
  if (error) return null;
  return { path, mimeType, name };
}

function contentToBytes(item: Record<string, unknown>): { bytes: Buffer; mimeType: string } | null {
  const mimeType = typeof item.mimeType === "string" ? item.mimeType : "application/octet-stream";
  if (typeof item.data === "string") {
    return { bytes: Buffer.from(item.data, "base64"), mimeType };
  }
  const resource = item.resource as Record<string, unknown> | undefined;
  if (resource && typeof resource.blob === "string") {
    return {
      bytes: Buffer.from(resource.blob, "base64"),
      mimeType: typeof resource.mimeType === "string" ? resource.mimeType : mimeType,
    };
  }
  return null;
}

export async function callTool(
  client: Client,
  job: JobRow,
  db: SupabaseClient,
  config: WorkerConfig,
): Promise<JobResult> {
  if (!job.tool_name) throw new Error("The connector job has no tool name.");
  const started = performance.now();
  const result = (await withTimeout(
    client.callTool({ name: job.tool_name, arguments: job.arguments }),
    config.connectorTimeoutMs,
    "Tool call",
  )) as {
    content?: Array<Record<string, unknown>>;
    isError?: boolean;
  };

  const texts: string[] = [];
  const images: StoredFile[] = [];
  const files: StoredFile[] = [];
  let bytesTotal = 0;
  let index = 0;

  for (const item of result.content ?? []) {
    if (index >= MAX_FILES) break;
    index += 1;
    const type = item.type;
    if (type === "text" && typeof item.text === "string") {
      texts.push(item.text);
      continue;
    }
    const binary = contentToBytes(item);
    if (!binary) {
      // Resource with inline text, links, or structured content.
      if (item.resource && typeof (item.resource as { text?: unknown }).text === "string") {
        texts.push(String((item.resource as { text: string }).text));
      }
      continue;
    }
    if (bytesTotal + binary.bytes.length > config.connectorMaxOutputBytes) continue;
    const stored = await storeBinary(
      db,
      job,
      binary.bytes,
      binary.mimeType,
      index,
      binary.mimeType.startsWith("image/") ? "image" : "file",
    );
    if (!stored) continue;
    bytesTotal += binary.bytes.length;
    if (binary.mimeType.startsWith("image/")) images.push(stored);
    else files.push(stored);
  }

  return {
    text: texts.join("\n\n").slice(0, MAX_TEXT_CHARS),
    images,
    files,
    isError: !!result.isError,
    durationMs: Math.round(performance.now() - started),
  };
}

/**
 * Claims and processes at most one connector job. Never throws for job-level
 * failures; the job is failed via RPC and the MCP connection is always closed.
 */
export async function processNextConnector(
  db: SupabaseClient,
  config: WorkerConfig,
  log: Log = () => {},
): Promise<{ status: "idle" | "done" | "failed" }> {
  const { data, error } = await db.rpc("claim_connector_job", {
    p_worker_id: config.workerId,
    p_stale_seconds: 300,
  });
  if (error) throw new Error(`Could not claim a connector job: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as JobRow | undefined;
  if (!row) return { status: "idle" };

  const workDir = await mkdtemp(join(tmpdir(), "connector-"));
  let client: Client | null = null;
  try {
    const { data: connectorData, error: connectorError } = await db
      .from("connectors")
      .select("id, workspace_id, name, kind, config, enabled, status")
      .eq("id", row.connector_id)
      .maybeSingle();
    if (connectorError) throw new Error(connectorError.message);
    const connector = connectorData as ConnectorRow | null;
    if (!connector) throw new Error("The connector no longer exists.");
    if (!connector.enabled || connector.status === "disabled")
      throw new Error("This connector is disabled.");

    log("connector.claimed", { jobId: row.id, connector: connector.name, kind: row.kind });
    client = await withTimeout(
      connect(connector, config, workDir),
      Math.min(60_000, config.connectorTimeoutMs),
      "Connect",
    );

    if (row.kind === "discover") {
      const list = await withTimeout(
        client.listTools(),
        config.connectorTimeoutMs,
        "Tool discovery",
      );
      const tools = compactTools((list.tools ?? []) as McpTool[]);
      const { error: saveError } = await db.rpc("save_connector_tools", {
        p_connector_id: connector.id,
        p_tools: tools,
        p_status: "ready",
        p_error: null,
      });
      if (saveError) throw new Error(`Could not save tools: ${saveError.message}`);
      const { error: completeError } = await db.rpc("complete_connector_job", {
        p_job_id: row.id,
        p_result: { text: "", images: [], files: [], isError: false, durationMs: 0, tools },
      });
      if (completeError) throw new Error(`Could not complete job: ${completeError.message}`);
      log("connector.tools", { jobId: row.id, count: tools.length });
      return { status: "done" };
    }

    const result = await callTool(client, row, db, config);
    const { error: completeError } = await db.rpc("complete_connector_job", {
      p_job_id: row.id,
      p_result: result,
    });
    if (completeError) throw new Error(`Could not complete job: ${completeError.message}`);
    log("connector.completed", {
      jobId: row.id,
      images: result.images.length,
      files: result.files.length,
      isError: result.isError,
    });
    return { status: "done" };
  } catch (error) {
    const message = safeMessage(error);
    try {
      await db.rpc("fail_connector_job", { p_job_id: row.id, p_error: message });
    } catch {
      // The claim lock expires and the job is retried.
    }
    log("connector.failed", { jobId: row.id, error: message });
    return { status: "failed" };
  } finally {
    if (client) await client.close().catch(() => undefined);
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Polls for connector jobs until `signal` aborts. */
export async function runConnectors(
  db: SupabaseClient,
  config: WorkerConfig,
  log: Log,
  signal: AbortSignal,
): Promise<void> {
  log("connectors.started", { workerId: config.workerId });
  while (!signal.aborted) {
    let outcome: { status: "idle" | "done" | "failed" };
    try {
      outcome = await processNextConnector(db, config, log);
    } catch (error) {
      log("connectors.error", { error: safeMessage(error) });
      outcome = { status: "failed" };
    }
    if (outcome.status === "idle") {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, config.pollIntervalMs);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
  }
}
