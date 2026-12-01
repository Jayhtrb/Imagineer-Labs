import type { ConnectionStatus, ProviderId } from "./catalog";

export type { ConnectionStatus };

export interface DiscoveredModel {
  id: string;
  displayName?: string;
  ownedBy?: string;
  contextWindow?: number;
}

export interface ProviderRequestContext {
  apiKey: string;
  /** Resolved base URL (provider default or user-supplied for custom endpoints). */
  baseUrl: string;
  /** Injected for testing and for SSRF-guarded fetches. Defaults to global fetch. */
  fetch?: typeof fetch;
  /** Per-request timeout. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ConnectionTestResult {
  status: ConnectionStatus;
  latencyMs: number;
  /** Safe, user-facing message. Never contains the API key. */
  message: string;
  models: DiscoveredModel[];
  httpStatus?: number;
}

/**
 * Contract every provider integration implements. New capabilities
 * (chat, embeddings, image/video generation) are added as optional methods
 * so existing adapters keep compiling.
 */
export interface ProviderAdapter {
  readonly id: ProviderId;
  /** Lists models available to the key. Throws `ProviderError` on failure. */
  listModels(ctx: ProviderRequestContext): Promise<DiscoveredModel[]>;
  /** Verifies the key; by default implemented via `listModels`. */
  testConnection(ctx: ProviderRequestContext): Promise<ConnectionTestResult>;
}
