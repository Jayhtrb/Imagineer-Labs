import "server-only";

import {
  estimateCostUsd,
  findPrice,
  getAdapter,
  maskApiKey,
  PROVIDERS,
  resolveBaseUrl,
  type ConnectionStatus,
  type ConnectionTestResult,
  type ProviderId,
} from "@imagineer/providers";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { decryptSecret, encryptSecret, getKeyRing, type KeyRing } from "./crypto";
import { usageEventSchema, type UsageEventInput } from "./schemas";
import { assertPublicEndpoint, endpointPolicyFromEnv, type EndpointPolicy } from "./url-guard";

/**
 * API Hub data-access layer. Every function takes a Supabase client that
 * carries the *user's* session, so RLS and the role checks inside the RPCs
 * apply. Plaintext keys exist only transiently in this module and are never
 * returned to callers that render UI.
 */

export type DB = SupabaseClient<Database>;

export class ApiHubError extends Error {
  constructor(
    message: string,
    readonly code:
      "not_configured" | "forbidden" | "not_found" | "invalid" | "conflict" | "unknown",
  ) {
    super(message);
    this.name = "ApiHubError";
  }
}

export interface Deps {
  keyRing?: KeyRing | null;
  endpointPolicy?: EndpointPolicy;
  fetch?: typeof fetch;
  newId?: () => string;
}

function requireKeyRing(deps: Deps): KeyRing {
  const ring = deps.keyRing === undefined ? getKeyRing() : deps.keyRing;
  if (!ring) {
    throw new ApiHubError(
      "Credential encryption is not configured on the server (CREDENTIALS_ENCRYPTION_KEYS).",
      "not_configured",
    );
  }
  return ring;
}

/** Translates Postgres / PostgREST errors into safe, user-facing errors. */
function fromDbError(error: { code?: string; message?: string } | null): ApiHubError {
  switch (error?.code) {
    case "42501":
      return new ApiHubError(
        "You don't have permission to do that in this workspace.",
        "forbidden",
      );
    case "P0002":
      return new ApiHubError("That connection no longer exists.", "not_found");
    case "23505":
      return new ApiHubError("A connection with that name already exists.", "conflict");
    case "23514":
    case "22023":
      return new ApiHubError("Some details were not valid.", "invalid");
    default:
      return new ApiHubError("Something went wrong. Please try again.", "unknown");
  }
}

// ─── Reads (safe for rendering: no secret material) ────────────────────────

export interface ConnectionSummary {
  id: string;
  provider: ProviderId;
  label: string;
  baseUrl: string | null;
  keyHint: string;
  status: ConnectionStatus;
  statusMessage: string | null;
  lastLatencyMs: number | null;
  lastTestedAt: string | null;
  modelsCount: number;
  keyRotatedAt: string;
  createdAt: string;
}

const CONNECTION_COLUMNS =
  "id, provider, label, base_url, key_hint, status, status_message, last_latency_ms, last_tested_at, models_count, key_rotated_at, created_at";

export async function listConnections(db: DB, workspaceId: string): Promise<ConnectionSummary[]> {
  const { data, error } = await db
    .from("api_credentials")
    .select(CONNECTION_COLUMNS)
    .eq("workspace_id", workspaceId)
    .order("provider")
    .order("created_at");
  if (error) throw fromDbError(error);
  return data.map((row) => ({
    id: row.id,
    provider: row.provider,
    label: row.label,
    baseUrl: row.base_url,
    keyHint: row.key_hint,
    status: row.status,
    statusMessage: row.status_message,
    lastLatencyMs: row.last_latency_ms,
    lastTestedAt: row.last_tested_at,
    modelsCount: row.models_count,
    keyRotatedAt: row.key_rotated_at,
    createdAt: row.created_at,
  }));
}

export interface ModelSummary {
  credentialId: string;
  modelId: string;
  displayName: string | null;
  contextWindow: number | null;
}

export async function listModels(db: DB, workspaceId: string): Promise<ModelSummary[]> {
  const { data, error } = await db
    .from("api_credential_models")
    .select("credential_id, model_id, display_name, context_window")
    .eq("workspace_id", workspaceId)
    .order("model_id")
    .limit(5000);
  if (error) throw fromDbError(error);
  return data.map((row) => ({
    credentialId: row.credential_id,
    modelId: row.model_id,
    displayName: row.display_name,
    contextWindow: row.context_window,
  }));
}

export type UsageUnit = "tokens" | "characters" | "seconds";

export interface UsageRow {
  provider: ProviderId;
  model: string | null;
  requests: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpricedRequests: number;
  /** What input/output counts measure: LLM tokens, or characters for text-to-speech. */
  unit: UsageUnit;
}

export async function getUsageSummary(
  db: DB,
  workspaceId: string,
  since: Date,
): Promise<UsageRow[]> {
  const { data, error } = await db.rpc("api_usage_summary", {
    p_workspace_id: workspaceId,
    p_since: since.toISOString(),
  });
  if (error) throw fromDbError(error);
  return (data ?? []).map((row) => ({
    provider: row.provider,
    model: row.model,
    requests: Number(row.requests),
    failures: Number(row.failures),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    costUsd: Number(row.cost_usd),
    unpricedRequests: Number(row.unpriced_requests),
    unit: row.unit as UsageUnit,
  }));
}

export interface HubSettings {
  monthlyBudgetUsd: number | null;
  alertThresholdPct: number;
}

export async function getSettings(db: DB, workspaceId: string): Promise<HubSettings> {
  const { data, error } = await db
    .from("api_hub_settings")
    .select("monthly_budget_usd, alert_threshold_pct")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw fromDbError(error);
  return {
    monthlyBudgetUsd: data?.monthly_budget_usd == null ? null : Number(data.monthly_budget_usd),
    alertThresholdPct: data?.alert_threshold_pct ?? 80,
  };
}

// ─── Mutations ─────────────────────────────────────────────────────────────

export interface CreateConnectionInput {
  workspaceId: string;
  provider: ProviderId;
  label: string;
  apiKey: string;
  baseUrl?: string;
}

export async function createConnection(
  db: DB,
  input: CreateConnectionInput,
  deps: Deps = {},
): Promise<string> {
  const ring = requireKeyRing(deps);
  const apiKey = input.apiKey.trim();

  let baseUrl: string | undefined;
  if (PROVIDERS[input.provider].requiresBaseUrl) {
    if (!input.baseUrl) throw new ApiHubError("Enter the endpoint's base URL.", "invalid");
    try {
      baseUrl = await assertPublicEndpoint(
        input.baseUrl,
        deps.endpointPolicy ?? endpointPolicyFromEnv(),
      );
    } catch (error) {
      throw new ApiHubError((error as Error).message, "invalid");
    }
  }

  const credentialId = (deps.newId ?? (() => crypto.randomUUID()))();
  const encrypted = encryptSecret(apiKey, { workspaceId: input.workspaceId, credentialId }, ring);

  const { error } = await db.rpc("create_api_credential", {
    p_id: credentialId,
    p_workspace_id: input.workspaceId,
    p_provider: input.provider,
    p_label: input.label.trim(),
    p_key_hint: maskApiKey(apiKey, input.provider),
    p_ciphertext: encrypted.ciphertext,
    p_iv: encrypted.iv,
    p_auth_tag: encrypted.authTag,
    p_key_id: encrypted.keyId,
    ...(baseUrl ? { p_base_url: baseUrl } : {}),
  });
  if (error) throw fromDbError(error);
  return credentialId;
}

export async function replaceConnectionKey(
  db: DB,
  input: { credentialId: string; apiKey: string },
  deps: Deps = {},
): Promise<void> {
  const ring = requireKeyRing(deps);
  const { data: row, error: readError } = await db
    .from("api_credentials")
    .select("workspace_id, provider")
    .eq("id", input.credentialId)
    .maybeSingle();
  if (readError) throw fromDbError(readError);
  if (!row) throw new ApiHubError("That connection no longer exists.", "not_found");

  const apiKey = input.apiKey.trim();
  const encrypted = encryptSecret(
    apiKey,
    { workspaceId: row.workspace_id, credentialId: input.credentialId },
    ring,
  );
  const { error } = await db.rpc("replace_api_credential_secret", {
    p_credential_id: input.credentialId,
    p_key_hint: maskApiKey(apiKey, row.provider),
    p_ciphertext: encrypted.ciphertext,
    p_iv: encrypted.iv,
    p_auth_tag: encrypted.authTag,
    p_key_id: encrypted.keyId,
  });
  if (error) throw fromDbError(error);
}

export async function removeConnection(db: DB, credentialId: string): Promise<void> {
  const { data, error } = await db
    .from("api_credentials")
    .delete()
    .eq("id", credentialId)
    .select("id");
  if (error) throw fromDbError(error);
  if (!data?.length) {
    throw new ApiHubError("You can't remove that connection, or it no longer exists.", "forbidden");
  }
}

export async function updateSettings(
  db: DB,
  workspaceId: string,
  settings: HubSettings,
): Promise<void> {
  const { error } = await db.from("api_hub_settings").upsert(
    {
      workspace_id: workspaceId,
      monthly_budget_usd: settings.monthlyBudgetUsd,
      alert_threshold_pct: settings.alertThresholdPct,
    },
    { onConflict: "workspace_id" },
  );
  if (error) throw fromDbError(error);
}

// ─── Using a connection ────────────────────────────────────────────────────

export interface UnlockedConnection {
  credentialId: string;
  workspaceId: string;
  provider: ProviderId;
  baseUrl: string;
  apiKey: string;
}

/**
 * Fetches and decrypts a connection for an outbound provider call. Shared by
 * the API Hub and the voice engine. RLS + the RPC's role check decide access.
 * Server-internal: the result must never be returned to the client.
 */
export async function unlockConnection(
  db: DB,
  credentialId: string,
  deps: Deps,
): Promise<UnlockedConnection> {
  const ring = requireKeyRing(deps);
  const { data, error } = await db.rpc("get_api_credential_secret", {
    p_credential_id: credentialId,
  });
  if (error) throw fromDbError(error);
  const row = data?.[0];
  if (!row) throw new ApiHubError("That connection no longer exists.", "not_found");

  const apiKey = decryptSecret(
    { ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag, keyId: row.key_id },
    { workspaceId: row.workspace_id, credentialId: row.credential_id },
    ring,
  );

  let baseUrl = resolveBaseUrl(row.provider, row.base_url);
  if (PROVIDERS[row.provider].requiresBaseUrl) {
    // Re-check at request time to narrow DNS-rebinding windows.
    baseUrl = await assertPublicEndpoint(baseUrl, deps.endpointPolicy ?? endpointPolicyFromEnv());
  }

  return {
    credentialId: row.credential_id,
    workspaceId: row.workspace_id,
    provider: row.provider,
    baseUrl,
    apiKey,
  };
}

export interface TestOutcome {
  status: ConnectionStatus;
  message: string;
  latencyMs: number;
  modelsCount: number;
}

/** Tests a connection, refreshes its model list and records the attempt as usage. */
export async function testConnection(
  db: DB,
  credentialId: string,
  deps: Deps = {},
): Promise<TestOutcome> {
  let connection: UnlockedConnection;

  try {
    connection = await unlockConnection(db, credentialId, deps);
  } catch (error) {
    if (error instanceof ApiHubError) throw error;
    // Decryption or endpoint-policy failure: record it on the connection.
    const message = error instanceof Error ? error.message : "The connection could not be used.";
    const { error: recordError } = await db.rpc("record_api_credential_test", {
      p_credential_id: credentialId,
      p_status: "error",
      p_message: message,
      p_latency_ms: 0,
    });
    if (recordError) throw fromDbError(recordError);
    return { status: "error", message, latencyMs: 0, modelsCount: 0 };
  }

  const result: ConnectionTestResult = await getAdapter(connection.provider).testConnection({
    apiKey: connection.apiKey,
    baseUrl: connection.baseUrl,
    fetch: deps.fetch,
  });

  const { error } = await db.rpc("record_api_credential_test", {
    p_credential_id: credentialId,
    p_status: result.status,
    p_message: result.message,
    p_latency_ms: result.latencyMs,
    p_models: result.models.map((m) => ({
      id: m.id,
      display_name: m.displayName ?? null,
      owned_by: m.ownedBy ?? null,
      context_window: m.contextWindow ?? null,
    })),
  });
  if (error) throw fromDbError(error);

  await recordUsage(db, {
    workspaceId: connection.workspaceId,
    credentialId,
    provider: connection.provider,
    model: null,
    operation: "connection_test",
    succeeded: result.status === "healthy",
    latencyMs: result.latencyMs,
  });

  return {
    status: result.status,
    message: result.message,
    latencyMs: result.latencyMs,
    modelsCount: result.models.length,
  };
}

/**
 * Appends a usage event. Cost is estimated from `api_model_pricing` when the
 * model has a known price; otherwise it is stored as NULL ("unpriced").
 * Future inference / generation features call this after each provider call.
 */
/**
 * Appends a usage event and returns its id (null if the insert returned none).
 * Cost is computed only from configured per-million prices for token-like
 * units. Image events (unit "images") are always stored unpriced: there is no
 * per-image price model yet, and we never guess one.
 */
export async function recordUsage(db: DB, event: UsageEventInput): Promise<number | null> {
  const parsed = usageEventSchema.parse(event);
  let costUsd: number | null = null;

  if (
    parsed.unit !== "images" &&
    parsed.model &&
    (parsed.inputTokens > 0 || parsed.outputTokens > 0)
  ) {
    const { data: rules } = await db
      .from("api_model_pricing")
      .select("model_pattern, input_per_million_usd, output_per_million_usd, effective_from")
      .eq("provider", parsed.provider)
      .eq("unit", parsed.unit)
      .lte("effective_from", new Date().toISOString().slice(0, 10))
      .order("effective_from", { ascending: false });
    const price = findPrice(
      parsed.model,
      (rules ?? []).map((r) => ({
        modelPattern: r.model_pattern,
        inputPerMillionUsd: Number(r.input_per_million_usd),
        outputPerMillionUsd: Number(r.output_per_million_usd),
      })),
    );
    costUsd = estimateCostUsd(parsed, price);
  }

  const { data: auth } = await db.auth.getUser();
  const { data: inserted, error } = await db
    .from("api_usage_events")
    .insert({
      workspace_id: parsed.workspaceId,
      credential_id: parsed.credentialId,
      provider: parsed.provider,
      model: parsed.model,
      operation: parsed.operation,
      succeeded: parsed.succeeded,
      input_tokens: parsed.inputTokens,
      output_tokens: parsed.outputTokens,
      unit: parsed.unit,
      cost_usd: costUsd,
      latency_ms: parsed.latencyMs,
      ...(parsed.providerRequestId ? { provider_request_id: parsed.providerRequestId } : {}),
      created_by: auth.user?.id,
    })
    .select("id")
    .single();
  if (error) throw fromDbError(error);
  return (inserted as { id?: number } | null)?.id ?? null;
}
