import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/database.types";
import { uploadImageAsset } from "@/lib/visual-assets/service";

/**
 * Connectors: user-registered MCP servers. The web app only stores configs and
 * queues jobs; the trusted render worker executes them. Admin-only mutations
 * are enforced by the server actions and again by RLS.
 */

export type DB = SupabaseClient<Database>;
export type ConnectorKind = Database["public"]["Enums"]["connector_kind"];
export type ConnectorJobKind = Database["public"]["Enums"]["connector_job_kind"];
export type ConnectorJobStatus = Database["public"]["Enums"]["connector_job_status"];

export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly code: "forbidden" | "not_found" | "invalid" | "unknown" = "unknown",
  ) {
    super(message);
    this.name = "ConnectorError";
  }
}

export interface ConnectorTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface ConnectorSummary {
  id: string;
  name: string;
  description: string | null;
  kind: ConnectorKind;
  config: Record<string, unknown>;
  status: string;
  enabled: boolean;
  tools: ConnectorTool[];
  lastError: string | null;
  createdAt: string;
}

export interface StoredOutput {
  path: string;
  mimeType: string;
  name: string;
}

export interface ConnectorJobSummary {
  id: string;
  connectorId: string;
  kind: ConnectorJobKind;
  toolName: string | null;
  status: ConnectorJobStatus;
  text: string;
  images: StoredOutput[];
  files: StoredOutput[];
  isError: boolean;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ConnectorConfigInput {
  name: string;
  description?: string | null;
  kind: ConnectorKind;
  enabled?: boolean;
  config: Record<string, unknown>;
}

function parseTools(value: Json | null): ConnectorTool[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (typeof record.name !== "string") return [];
    return [
      {
        name: record.name,
        description: typeof record.description === "string" ? record.description : "",
        inputSchema: record.inputSchema ?? {},
      },
    ];
  });
}

function outputs(value: unknown): StoredOutput[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (typeof record.path !== "string") return [];
    return [
      {
        path: record.path,
        mimeType:
          typeof record.mimeType === "string" ? record.mimeType : "application/octet-stream",
        name: typeof record.name === "string" ? record.name : "output",
      },
    ];
  });
}

function toSummary(row: Database["public"]["Tables"]["connectors"]["Row"]): ConnectorSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    kind: row.kind,
    config: (row.config as Record<string, unknown> | null) ?? {},
    status: row.status,
    enabled: row.enabled,
    tools: parseTools(row.tools),
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

function toJobSummary(
  row: Database["public"]["Tables"]["connector_jobs"]["Row"],
): ConnectorJobSummary {
  const result = (row.result as Record<string, unknown> | null) ?? {};
  return {
    id: row.id,
    connectorId: row.connector_id,
    kind: row.kind,
    toolName: row.tool_name,
    status: row.status,
    text: typeof result.text === "string" ? result.text : "",
    images: outputs(result.images),
    files: outputs(result.files),
    isError: result.isError === true,
    error: row.error,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

export async function listConnectors(db: DB, workspaceId: string): Promise<ConnectorSummary[]> {
  const { data, error } = await db
    .from("connectors")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: true });
  if (error) throw new ConnectorError("Could not load connectors.");
  return (data ?? []).map(toSummary);
}

export async function createConnector(
  db: DB,
  workspaceId: string,
  input: ConnectorConfigInput,
): Promise<string> {
  const { data, error } = await db
    .from("connectors")
    .insert({
      workspace_id: workspaceId,
      name: input.name,
      description: input.description ?? null,
      kind: input.kind,
      enabled: input.enabled ?? true,
      config: input.config as Json,
    })
    .select("id")
    .single();
  if (error) throw new ConnectorError("Could not create the connector.");
  return data.id;
}

export async function updateConnector(
  db: DB,
  connectorId: string,
  input: Partial<ConnectorConfigInput>,
): Promise<void> {
  const patch: Database["public"]["Tables"]["connectors"]["Update"] = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description;
  if (input.kind !== undefined) patch.kind = input.kind;
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  if (input.config !== undefined) patch.config = input.config as Json;
  const { error } = await db.from("connectors").update(patch).eq("id", connectorId);
  if (error) throw new ConnectorError("Could not update the connector.");
}

export async function deleteConnector(db: DB, connectorId: string): Promise<void> {
  const { data, error } = await db.from("connectors").delete().eq("id", connectorId).select("id");
  if (error) throw new ConnectorError("Could not delete the connector.");
  if (!data?.length) throw new ConnectorError("You can't delete that connector.", "forbidden");
}

async function connectorWorkspace(db: DB, connectorId: string): Promise<string> {
  const { data, error } = await db
    .from("connectors")
    .select("workspace_id")
    .eq("id", connectorId)
    .maybeSingle();
  if (error) throw new ConnectorError("Could not load the connector.");
  if (!data) throw new ConnectorError("That connector no longer exists.", "not_found");
  return data.workspace_id;
}

export async function enqueueJob(
  db: DB,
  input: {
    connectorId: string;
    kind: ConnectorJobKind;
    toolName?: string | null;
    arguments?: Record<string, unknown>;
  },
): Promise<string> {
  const workspaceId = await connectorWorkspace(db, input.connectorId);
  const { data, error } = await db
    .from("connector_jobs")
    .insert({
      workspace_id: workspaceId,
      connector_id: input.connectorId,
      kind: input.kind,
      tool_name: input.toolName ?? null,
      arguments: (input.arguments ?? {}) as Json,
    })
    .select("id")
    .single();
  if (error) throw new ConnectorError("Could not queue the connector job.");
  return data.id;
}

export async function getJob(db: DB, jobId: string): Promise<ConnectorJobSummary | null> {
  const { data, error } = await db.from("connector_jobs").select("*").eq("id", jobId).maybeSingle();
  if (error) throw new ConnectorError("Could not load the connector job.");
  return data ? toJobSummary(data) : null;
}

export async function latestJobs(
  db: DB,
  workspaceId: string,
  connectorId?: string,
): Promise<ConnectorJobSummary[]> {
  let query = db
    .from("connector_jobs")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(25);
  if (connectorId) query = query.eq("connector_id", connectorId);
  const { data, error } = await query;
  if (error) throw new ConnectorError("Could not load connector activity.");
  return (data ?? []).map(toJobSummary);
}

/** Downloads a stored image output and imports it into the asset library. */
export async function saveOutputToLibrary(
  db: DB,
  input: { workspaceId: string; job: ConnectorJobSummary; path: string; name: string },
): Promise<string> {
  const output = input.job.images.find((image) => image.path === input.path);
  if (!output) throw new ConnectorError("That image isn't part of this job.", "invalid");
  const { data: blob, error } = await db.storage.from("connectors").download(output.path);
  if (error || !blob) throw new ConnectorError("Could not download the connector output.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const asset = await uploadImageAsset(db, {
    workspaceId: input.workspaceId,
    name: input.name.slice(0, 200) || output.name,
    bytes,
    declaredMimeType: output.mimeType,
  });
  return asset.id;
}
