import { AnthropicAdapter } from "./adapters/anthropic";
import { ElevenLabsAdapter } from "./adapters/elevenlabs";
import { GeminiAdapter } from "./adapters/gemini";
import { HuggingFaceAdapter } from "./adapters/huggingface";
import { OpenAICompatibleAdapter } from "./adapters/openai-compatible";
import { SarvamAdapter } from "./adapters/sarvam";
import { PROVIDERS, type ProviderId } from "./catalog";
import type { ProviderAdapter } from "./types";

/**
 * Provider → adapter map. To add an integration: add its id to the catalog
 * (and the `ai_provider` DB enum), implement `ProviderAdapter`, register here.
 */
const ADAPTERS: Record<ProviderId, ProviderAdapter> = {
  openai: new OpenAICompatibleAdapter("openai"),
  anthropic: new AnthropicAdapter(),
  gemini: new GeminiAdapter(),
  deepseek: new OpenAICompatibleAdapter("deepseek"),
  groq: new OpenAICompatibleAdapter("groq"),
  huggingface: new HuggingFaceAdapter(),
  openai_compatible: new OpenAICompatibleAdapter("openai_compatible"),
  elevenlabs: new ElevenLabsAdapter(),
  sarvam: new SarvamAdapter(),
};

export function getAdapter(provider: ProviderId): ProviderAdapter {
  return ADAPTERS[provider];
}

/** Resolves the base URL for a connection; custom endpoints must supply one. */
export function resolveBaseUrl(provider: ProviderId, customBaseUrl?: string | null): string {
  const info = PROVIDERS[provider];
  if (info.requiresBaseUrl) {
    if (!customBaseUrl) throw new Error(`${info.name} requires a base URL.`);
    return customBaseUrl.replace(/\/+$/, "");
  }
  // Known providers always use their official endpoint.
  return info.defaultBaseUrl as string;
}
