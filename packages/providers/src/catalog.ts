/**
 * Client-safe provider catalog. Contains display metadata only — no secrets,
 * no network code — so it can be imported by Client Components.
 *
 * `ProviderId` values must match the `public.ai_provider` enum in
 * `supabase/migrations/*_api_hub.sql`.
 */
export const PROVIDER_IDS = [
  "openai",
  "anthropic",
  "gemini",
  "deepseek",
  "groq",
  "huggingface",
  "openai_compatible",
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

/** Normalised outcome of a connection test. Mirrors `public.api_connection_status`. */
export const CONNECTION_STATUSES = [
  "untested",
  "healthy",
  "invalid_key",
  "rate_limited",
  "unreachable",
  "error",
] as const;

export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  /** Short tagline shown on provider cards. */
  description: string;
  /** Default API base URL. `null` when the user must supply one. */
  defaultBaseUrl: string | null;
  /** Whether the connection form asks for a base URL. */
  requiresBaseUrl: boolean;
  /** Where users create keys. */
  keysUrl: string | null;
  /** Placeholder for the key input (format hint only — never a real key). */
  keyPlaceholder: string;
  /** Known key prefixes, used for a soft format warning. */
  keyPrefixes: readonly string[];
  /** Brand-neutral monogram + accent used by the UI. */
  monogram: string;
  accent: "orange" | "purple" | "graphite";
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  openai: {
    id: "openai",
    name: "OpenAI",
    description: "GPT and reasoning models, embeddings, images and speech.",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresBaseUrl: false,
    keysUrl: "https://platform.openai.com/api-keys",
    keyPlaceholder: "sk-…",
    keyPrefixes: ["sk-"],
    monogram: "OA",
    accent: "graphite",
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    description: "Claude models for writing, analysis and agents.",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    requiresBaseUrl: false,
    keysUrl: "https://console.anthropic.com/settings/keys",
    keyPlaceholder: "sk-ant-…",
    keyPrefixes: ["sk-ant-"],
    monogram: "AN",
    accent: "orange",
  },
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    description: "Gemini multimodal models via the Generative Language API.",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresBaseUrl: false,
    keysUrl: "https://aistudio.google.com/app/apikey",
    keyPlaceholder: "AIza…",
    keyPrefixes: ["AIza"],
    monogram: "GE",
    accent: "purple",
  },
  deepseek: {
    id: "deepseek",
    name: "DeepSeek",
    description: "DeepSeek chat and reasoning models.",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    requiresBaseUrl: false,
    keysUrl: "https://platform.deepseek.com/api_keys",
    keyPlaceholder: "sk-…",
    keyPrefixes: ["sk-"],
    monogram: "DS",
    accent: "purple",
  },
  groq: {
    id: "groq",
    name: "Groq",
    description: "Low-latency inference for open models.",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresBaseUrl: false,
    keysUrl: "https://console.groq.com/keys",
    keyPlaceholder: "gsk_…",
    keyPrefixes: ["gsk_"],
    monogram: "GQ",
    accent: "orange",
  },
  huggingface: {
    id: "huggingface",
    name: "Hugging Face",
    description: "Inference Providers router for thousands of open models.",
    defaultBaseUrl: "https://router.huggingface.co/v1",
    requiresBaseUrl: false,
    keysUrl: "https://huggingface.co/settings/tokens",
    keyPlaceholder: "hf_…",
    keyPrefixes: ["hf_"],
    monogram: "HF",
    accent: "orange",
  },
  openai_compatible: {
    id: "openai_compatible",
    name: "Custom endpoint",
    description: "Any OpenAI-compatible API — self-hosted, gateway or proxy.",
    defaultBaseUrl: null,
    requiresBaseUrl: true,
    keysUrl: null,
    keyPlaceholder: "Your API key",
    keyPrefixes: [],
    monogram: "API",
    accent: "graphite",
  },
};

export const PROVIDER_LIST: readonly ProviderInfo[] = PROVIDER_IDS.map((id) => PROVIDERS[id]);

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && (PROVIDER_IDS as readonly string[]).includes(value);
}

/**
 * A short, non-reversible hint for displaying a key, e.g. `sk-…a1B2`.
 * Reveals at most the known prefix and the last 4 characters.
 */
export function maskApiKey(apiKey: string, provider?: ProviderId): string {
  const key = apiKey.trim();
  if (key.length < 12) return "••••";
  const prefix = provider
    ? (PROVIDERS[provider].keyPrefixes.find((p) => key.startsWith(p)) ?? "")
    : "";
  return `${prefix}…${key.slice(-4)}`;
}

/** Soft check — returns a warning message when a key doesn't look like the provider's format. */
export function keyFormatWarning(provider: ProviderId, apiKey: string): string | null {
  const { keyPrefixes, name } = PROVIDERS[provider];
  if (keyPrefixes.length === 0) return null;
  return keyPrefixes.some((p) => apiKey.trim().startsWith(p))
    ? null
    : `This doesn't look like a ${name} key (expected it to start with ${keyPrefixes.join(" or ")}).`;
}
