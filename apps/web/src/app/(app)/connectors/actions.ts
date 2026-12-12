"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  ConnectorError,
  createConnector,
  deleteConnector,
  enqueueJob,
  getJob,
  saveOutputToLibrary,
  updateConnector,
  type ConnectorJobSummary,
} from "@/lib/connectors/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

/**
 * Connector management actions. Every mutation re-authenticates, requires the
 * `admin` role (connectors can run arbitrary MCP servers on the trusted worker)
 * and relies on RLS as the second line of defence.
 */

export interface ConnectorActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  nonce?: number;
  jobId?: string;
}

export interface ConnectorJobStatusState {
  ok: boolean;
  error?: string;
  job?: Pick<ConnectorJobSummary, "id" | "status" | "text" | "isError" | "error"> & {
    images: number;
    files: number;
  };
}

const UUID = z.uuid();

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

async function requireAdmin() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace)
    throw new ConnectorError("Sign in to manage connectors.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, "admin"))
    throw new ConnectorError("Only workspace admins can manage connectors.", "forbidden");
  return workspace;
}

function failure(error: unknown): ConnectorActionState {
  if (error instanceof ConnectorError)
    return { ok: false, error: error.message, nonce: Date.now() };
  console.error("[connectors] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

function parseLines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseKeyValues(value: string, separator: "=" | ":"): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of parseLines(value)) {
    const index = line.indexOf(separator);
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    const val = line.slice(index + 1).trim();
    if (key) entries[key] = val;
  }
  return entries;
}

const createSchema = z.object({
  name: z.string().trim().min(1, "Give the connector a name.").max(120),
  description: z.string().trim().max(500).optional(),
  kind: z.enum(["mcp_stdio", "mcp_http"]),
  command: z.string().trim().max(500).optional(),
  args: z.string().max(4000).optional(),
  env: z.string().max(4000).optional(),
  url: z.string().trim().max(500).optional(),
  headers: z.string().max(4000).optional(),
});

export async function createConnectorAction(
  _prev: ConnectorActionState,
  formData: FormData,
): Promise<ConnectorActionState> {
  try {
    const workspace = await requireAdmin();
    const parsed = createSchema.safeParse({
      name: text(formData, "name"),
      description: text(formData, "description") || undefined,
      kind: text(formData, "kind") || "mcp_stdio",
      command: text(formData, "command") || undefined,
      args: text(formData, "args") || undefined,
      env: text(formData, "env") || undefined,
      url: text(formData, "url") || undefined,
      headers: text(formData, "headers") || undefined,
    });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };
    const input = parsed.data;

    let config: Record<string, unknown>;
    if (input.kind === "mcp_stdio") {
      if (!input.command)
        return {
          ok: false,
          error: "Add the command that starts the MCP server.",
          nonce: Date.now(),
        };
      config = {
        command: input.command,
        args: parseLines(input.args ?? ""),
        env: parseKeyValues(input.env ?? "", "="),
      };
    } else {
      if (!input.url || !/^https?:\/\//i.test(input.url))
        return { ok: false, error: "Add an http(s) URL for the MCP server.", nonce: Date.now() };
      config = { url: input.url, headers: parseKeyValues(input.headers ?? "", ":") };
    }

    const db = await createClient();
    await createConnector(db, workspace.id, {
      name: input.name,
      description: input.description ?? null,
      kind: input.kind,
      config,
    });
    revalidatePath("/connectors");
    return {
      ok: true,
      message: "Connector added. Discover its tools to verify it.",
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}

export async function deleteConnectorAction(
  _prev: ConnectorActionState,
  formData: FormData,
): Promise<ConnectorActionState> {
  try {
    await requireAdmin();
    const connectorId = text(formData, "connectorId");
    if (!UUID.safeParse(connectorId).success)
      return { ok: false, error: "Unknown connector.", nonce: Date.now() };
    const db = await createClient();
    await deleteConnector(db, connectorId);
    revalidatePath("/connectors");
    return { ok: true, message: "Connector deleted.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function toggleConnectorAction(
  _prev: ConnectorActionState,
  formData: FormData,
): Promise<ConnectorActionState> {
  try {
    await requireAdmin();
    const connectorId = text(formData, "connectorId");
    const enabled = text(formData, "enabled") === "true";
    if (!UUID.safeParse(connectorId).success)
      return { ok: false, error: "Unknown connector.", nonce: Date.now() };
    const db = await createClient();
    await updateConnector(db, connectorId, { enabled });
    revalidatePath("/connectors");
    return {
      ok: true,
      message: enabled ? "Connector enabled." : "Connector disabled.",
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}

export async function discoverToolsAction(
  _prev: ConnectorActionState,
  formData: FormData,
): Promise<ConnectorActionState> {
  try {
    await requireAdmin();
    const connectorId = text(formData, "connectorId");
    if (!UUID.safeParse(connectorId).success)
      return { ok: false, error: "Unknown connector.", nonce: Date.now() };
    const db = await createClient();
    const jobId = await enqueueJob(db, { connectorId, kind: "discover" });
    revalidatePath("/connectors");
    return { ok: true, message: "Discovering tools…", jobId, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function runToolAction(
  _prev: ConnectorActionState,
  formData: FormData,
): Promise<ConnectorActionState> {
  try {
    const workspace = await requireAdmin();
    const connectorId = text(formData, "connectorId");
    const toolName = text(formData, "toolName");
    if (!UUID.safeParse(connectorId).success || !toolName)
      return { ok: false, error: "Unknown connector or tool.", nonce: Date.now() };
    const rawArgs = text(formData, "arguments") || "{}";
    if (rawArgs.length > 20_000)
      return { ok: false, error: "Tool arguments are too large.", nonce: Date.now() };
    let args: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawArgs);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("not an object");
      args = parsed as Record<string, unknown>;
    } catch {
      return { ok: false, error: "Tool arguments must be a JSON object.", nonce: Date.now() };
    }
    const db = await createClient();
    const jobId = await enqueueJob(db, {
      connectorId,
      kind: "call",
      toolName,
      arguments: args,
    });
    void workspace;
    revalidatePath("/connectors");
    return { ok: true, message: "Tool call queued…", jobId, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function connectorJobStatusAction(jobId: string): Promise<ConnectorJobStatusState> {
  try {
    const viewer = await getViewerContext();
    if (!viewer.user || !viewer.activeWorkspace) return { ok: false, error: "Not signed in." };
    if (!UUID.safeParse(jobId).success) return { ok: false, error: "Unknown job." };
    const db = await createClient();
    const job = await getJob(db, jobId);
    if (!job) return { ok: false, error: "Job not found." };
    return {
      ok: true,
      job: {
        id: job.id,
        status: job.status,
        text: job.text.slice(0, 4000),
        isError: job.isError,
        error: job.error,
        images: job.images.length,
        files: job.files.length,
      },
    };
  } catch {
    return { ok: false, error: "Could not read the job." };
  }
}

export async function saveConnectorImageAction(
  _prev: ConnectorActionState,
  formData: FormData,
): Promise<ConnectorActionState> {
  try {
    const workspace = await requireAdmin();
    const jobId = text(formData, "jobId");
    const path = text(formData, "path");
    const name = text(formData, "name");
    if (!UUID.safeParse(jobId).success || !path)
      return { ok: false, error: "Unknown output.", nonce: Date.now() };
    const db = await createClient();
    const job = await getJob(db, jobId);
    if (!job) return { ok: false, error: "Job not found.", nonce: Date.now() };
    await saveOutputToLibrary(db, {
      workspaceId: workspace.id,
      job,
      path,
      name: name || `Connector output ${job.toolName ?? ""}`.trim(),
    });
    revalidatePath("/connectors");
    revalidatePath("/assets");
    return {
      ok: true,
      message: "Saved to the Asset Library. Insert it from a composition's Scene images.",
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}
