import { capabilitiesFor } from "../capabilities";
import { ImageGenerationError } from "../errors";
import type { ImageGenerationResult, ImageProvider } from "../types";

/**
 * OpenAI image adapter — architecture only in Increment 1. Discovery and
 * capability profiles are wired so models appear in the API Hub; `generate`
 * is intentionally not implemented until the request/response mapping is
 * checked against the live API (Increment 2). It uses the workspace's
 * encrypted OpenAI connection from the API Hub; no separate credentials.
 */
export class OpenAIImageAdapter implements ImageProvider {
  readonly id = "openai" as const;
  readonly label = "OpenAI";
  readonly apiProvider = "openai" as const;
  readonly live = false;

  isImageModel(modelId: string) {
    return /^(gpt-image-|dall-e-)/.test(modelId);
  }

  capabilities(modelId: string) {
    return capabilitiesFor("openai", modelId);
  }

  async generate(): Promise<ImageGenerationResult> {
    throw new ImageGenerationError("not_enabled", "OpenAI image generation is not enabled yet.");
  }
}
