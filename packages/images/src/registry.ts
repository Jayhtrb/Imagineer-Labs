import { GeminiImageAdapter } from "./adapters/gemini";
import { OpenAIImageAdapter } from "./adapters/openai";
import { MockImageProvider } from "./mock";
import { IMAGE_PROVIDER_IDS, type ImageProvider, type ImageProviderId } from "./types";

const factories: Record<ImageProviderId, (options: { live?: boolean }) => ImageProvider> = {
  openai: (o) => new OpenAIImageAdapter(o),
  gemini: (o) => new GeminiImageAdapter(o),
  mock: () => new MockImageProvider(),
};

/**
 * The adapter for an image provider. New providers are added here only.
 * `live` (real provider calls) is decided by server configuration and is off
 * unless explicitly enabled.
 */
export function getImageProvider(
  id: ImageProviderId,
  options: { live?: boolean } = {},
): ImageProvider {
  return factories[id](options);
}

export function isImageProviderId(value: string): value is ImageProviderId {
  return (IMAGE_PROVIDER_IDS as readonly string[]).includes(value);
}

/** Image provider for an API Hub connection's provider, if any. */
export function imageProviderForConnection(apiProvider: string): ImageProviderId | null {
  return apiProvider === "openai" || apiProvider === "gemini" ? apiProvider : null;
}
