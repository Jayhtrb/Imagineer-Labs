import { createDecipheriv } from "node:crypto";
import { PROVIDERS, resolveBaseUrl, type ProviderId } from "@imagineer/providers";

/**
 * Resolves an API Hub LLM credential for background agent workers/tools.
 *
 * The bridge runs without a user session, so it reads the same encrypted
 * credential tables with the service-role key and decrypts with the existing
 * CREDENTIALS_ENCRYPTION_KEYS key ring (same format/AAD as the web app). No API
 * keys are duplicated, cached or written to disk; the plaintext only lives in
 * memory long enough to pass it to Hermes via the child environment.
 */

export class HubCredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HubCredentialError";
  }
}

const NON_CHAT =
  /embed|whisper|tts|speech|dall-?e|image|moderation|audio|realtime|transcribe|guard|rerank|search|vision-preview|computer-use/i;
const PREFERRED = [
  /gpt-4\.1-mini|gpt-4o-mini|gpt-5-mini/i,
  /claude-.*(sonnet|haiku)/i,
  /gemini-.*flash/i,
  /deepseek-chat/i,
  /llama-3\.[13].*70b|llama-3.*8b/i,
  /qwen|mistral|mixtral/i,
];

interface CredentialRow {
  id: string;
  workspace_id: string;
  provider: string;
  base_url: string | null;
  status: string;
}

interface SecretRow {
  ciphertext: string;
  iv: string;
  auth_tag: string;
  key_id: string;
}

export interface HubCredentialInput {
  workspaceId?: string;
  credentialId?: string;
  /** Optional explicit model id; otherwise a sensible chat model is chosen. */
  model?: string;
  /** Override for tests. */
  fetchImpl?: typeof fetch;
}

export interface ResolvedHubCredential {
  workspaceId: string;
  credentialId: string;
  provider: ProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
}

function decodeKeyRing(raw: string | undefined): Map<string, Buffer> {
  if (!raw?.trim()) {
    throw new HubCredentialError(
      "CREDENTIALS_ENCRYPTION_KEYS is not configured on this worker host.",
    );
  }
  const ring = new Map<string, Buffer>();
  for (const entry of raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)) {
    const separator = entry.indexOf(":");
    const id = entry.slice(0, separator);
    const encoded = entry.slice(separator + 1);
    if (separator < 1 || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
      throw new HubCredentialError(
        "CREDENTIALS_ENCRYPTION_KEYS entries must look like id:base64key.",
      );
    }
    const key = Buffer.from(encoded, "base64");
    if (key.length !== 32) {
      throw new HubCredentialError(`Encryption key "${id}" must be 32 bytes (base64-encoded).`);
    }
    ring.set(id, key);
  }
  return ring;
}

function decryptCredential(secret: SecretRow, workspaceId: string, credentialId: string): string {
  const ring = decodeKeyRing(process.env.CREDENTIALS_ENCRYPTION_KEYS);
  const key = ring.get(secret.key_id);
  if (!key) {
    throw new HubCredentialError(
      `Encryption key "${secret.key_id}" is not configured on this worker host.`,
    );
  }
  const aad = Buffer.from(`imagineer:api-credential:v1:${workspaceId}:${credentialId}`, "utf8");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(secret.iv, "base64"));
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(secret.auth_tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(secret.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new HubCredentialError("Stored API Hub credential could not be decrypted.");
  }
}

async function restGet<T>(fetchImpl: typeof fetch, path: string): Promise<T[]> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new HubCredentialError(
      "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required to resolve API Hub credentials on the worker.",
    );
  }
  const response = await fetchImpl(`${supabaseUrl.replace(/\/+$/, "")}/rest/v1/${path}`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new HubCredentialError(`Could not read API Hub credentials (HTTP ${response.status}).`);
  }
  const data = (await response.json()) as unknown;
  return Array.isArray(data) ? (data as T[]) : [];
}

function isLlmProvider(provider: string): provider is ProviderId {
  return provider in PROVIDERS && PROVIDERS[provider as ProviderId].capabilities.includes("llm");
}

function pickModel(ids: readonly string[], preferred?: string): string {
  if (preferred && preferred.trim()) return preferred.trim();
  const chat = ids.filter((id) => !NON_CHAT.test(id));
  for (const pattern of PREFERRED) {
    const match = chat.find((id) => pattern.test(id));
    if (match) return match;
  }
  const fallback = chat[0] ?? ids[0];
  if (!fallback)
    throw new HubCredentialError("The API Hub LLM connection has no discovered chat model.");
  return fallback;
}

export async function resolveHubCredential(
  input: HubCredentialInput,
): Promise<ResolvedHubCredential> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let workspaceId = input.workspaceId?.trim() || undefined;
  let credential: CredentialRow | undefined;

  if (input.credentialId) {
    if (!/^[0-9a-f-]{36}$/i.test(input.credentialId)) {
      throw new HubCredentialError("Invalid API Hub credential id.");
    }
    const rows = await restGet<CredentialRow>(
      fetchImpl,
      `api_credentials?select=id,workspace_id,provider,base_url,status&id=eq.${encodeURIComponent(input.credentialId)}`,
    );
    credential = rows[0];
    if (!credential) throw new HubCredentialError("API Hub connection not found.");
    if (workspaceId && credential.workspace_id !== workspaceId) {
      throw new HubCredentialError("API Hub connection does not belong to this workspace.");
    }
    workspaceId = credential.workspace_id;
  } else {
    if (!workspaceId) {
      throw new HubCredentialError(
        "A workspaceId (or credentialId) is required to select an API Hub connection.",
      );
    }
    const rows = await restGet<CredentialRow>(
      fetchImpl,
      `api_credentials?select=id,workspace_id,provider,base_url,status&workspace_id=eq.${encodeURIComponent(workspaceId)}&status=eq.healthy&order=created_at.asc`,
    );
    credential = rows.find((row) => isLlmProvider(row.provider));
    if (!credential) {
      throw new HubCredentialError(
        "No healthy LLM connection is configured in this workspace's API Hub.",
      );
    }
  }

  if (!isLlmProvider(credential.provider)) {
    throw new HubCredentialError(
      `API Hub connection provider "${credential.provider}" does not support LLM text generation.`,
    );
  }
  const provider = credential.provider;
  const [secret] = await restGet<SecretRow>(
    fetchImpl,
    `api_credential_secrets?select=ciphertext,iv,auth_tag,key_id&credential_id=eq.${encodeURIComponent(credential.id)}`,
  );
  if (!secret) throw new HubCredentialError("API Hub credential secret is missing.");
  const apiKey = decryptCredential(secret, credential.workspace_id, credential.id);
  let baseUrl: string;
  try {
    baseUrl = resolveBaseUrl(provider, credential.base_url);
  } catch (error) {
    throw new HubCredentialError(
      error instanceof Error ? error.message : "Could not resolve the provider base URL.",
    );
  }
  const modelRows = await restGet<{ model_id: string }>(
    fetchImpl,
    `api_credential_models?select=model_id&credential_id=eq.${encodeURIComponent(credential.id)}&limit=200`,
  );
  const model = pickModel(
    modelRows.map((row) => row.model_id),
    input.model,
  );
  return {
    workspaceId: credential.workspace_id,
    credentialId: credential.id,
    provider,
    baseUrl,
    apiKey,
    model,
  };
}
