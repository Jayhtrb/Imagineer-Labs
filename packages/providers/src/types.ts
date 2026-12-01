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

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** Provider-neutral chat completion request. */
export interface ChatRequest {
  model: string;
  system?: string;
  messages: ChatMessage[];
  /** Omitted when undefined so each model uses its own default. */
  temperature?: number;
  maxTokens?: number;
  /** Ask the provider for a JSON object response where supported. */
  json?: boolean;
}

export interface ChatResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Provider-reported stop reason, normalised to lower case when present. */
  finishReason?: string;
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
  /** Text generation, for providers that offer it. */
  chat?(ctx: ProviderRequestContext, request: ChatRequest): Promise<ChatResult>;
}
