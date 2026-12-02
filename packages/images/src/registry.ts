import { GeminiImageAdapter } from "./adapters/gemini";
import { OpenAIImageAdapter } from "./adapters/openai";
import { MockImageProvider } from "./mock";
import { IMAGE_PROVIDER_IDS, type ImageProvider, type ImageProviderId } from "./types";

const factories: Record<ImageProviderId, () => ImageProvider> = {
  openai: () => new OpenAIImageAdapter(),
  gemini: () => new GeminiImageAdapter(),
  mock: () => new MockImageProvider(),
};

/** The adapter for an image provider. New providers are added here only. */
export function getImageProvider(id: ImageProviderId): ImageProvider {
  return factories[id]();
}

export function isImageProviderId(value: string): value is ImageProviderId {
  return (IMAGE_PROVIDER_IDS as readonly string[]).includes(value);
}

/** Image provider for an API Hub connection's provider, if any. */
export function imageProviderForConnection(apiProvider: string): ImageProviderId | null {
  return apiProvider === "openai" || apiProvider === "gemini" ? apiProvider : null;
}
