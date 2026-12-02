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
  "elevenlabs",
  "sarvam",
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

/**
 * What a connection can be used for. Voice features only offer `voice`
 * connections; the Visual Asset Studio only offers `image` connections
 * (see @imagineer/images for which models and whether calls are live).
 */
export type ProviderCapability = "llm" | "voice" | "image";

export interface ProviderInfo {
  id: ProviderId;
  capabilities: readonly ProviderCapability[];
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
    capabilities: ["llm", "voice", "image"],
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
    capabilities: ["llm"],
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
    capabilities: ["llm", "image"],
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
    capabilities: ["llm"],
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
    capabilities: ["llm"],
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
    capabilities: ["llm"],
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
    capabilities: ["llm", "voice"],
    name: "Custom endpoint",
    description: "Any OpenAI-compatible API — self-hosted, gateway, proxy or local voice server.",
    defaultBaseUrl: null,
    requiresBaseUrl: true,
    keysUrl: null,
    keyPlaceholder: "Your API key",
    keyPrefixes: [],
    monogram: "API",
    accent: "graphite",
  },
  elevenlabs: {
    id: "elevenlabs",
    capabilities: ["voice"],
    name: "ElevenLabs",
    description: "Lifelike multilingual text-to-speech and a large voice library.",
    defaultBaseUrl: "https://api.elevenlabs.io/v1",
    requiresBaseUrl: false,
    keysUrl: "https://elevenlabs.io/app/settings/api-keys",
    keyPlaceholder: "sk_…",
    // Older keys have no prefix, so don't warn on format.
    keyPrefixes: [],
    monogram: "XI",
    accent: "purple",
  },
  sarvam: {
    id: "sarvam",
    capabilities: ["voice"],
    name: "Sarvam AI",
    description: "Bulbul text-to-speech for Indian languages and Indian English.",
    defaultBaseUrl: "https://api.sarvam.ai",
    requiresBaseUrl: false,
    // Keys are created in the Sarvam dashboard; no stable deep link is documented.
    keysUrl: null,
    keyPlaceholder: "Your Sarvam API subscription key",
    // No documented key format, so don't warn on it.
    keyPrefixes: [],
    monogram: "SV",
    accent: "orange",
  },
};

export function providersWithCapability(capability: ProviderCapability): ProviderInfo[] {
  return PROVIDER_LIST.filter((p) => p.capabilities.includes(capability));
}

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
