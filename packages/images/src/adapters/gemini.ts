import { capabilitiesFor } from "../capabilities";
import { ImageGenerationError } from "../errors";
import type { ImageGenerationResult, ImageProvider } from "../types";

/**
 * Google Gemini / Imagen image adapter — architecture only in Increment 1
 * (see OpenAIImageAdapter). Uses the workspace's API Hub Gemini connection.
 */
export class GeminiImageAdapter implements ImageProvider {
  readonly id = "gemini" as const;
  readonly label = "Google Gemini";
  readonly apiProvider = "gemini" as const;
  readonly live = false;

  isImageModel(modelId: string) {
    const bare = modelId.replace(/^models\//, "");
    return /^imagen-/.test(bare) || /^gemini-.*image/.test(bare);
  }

  capabilities(modelId: string) {
    return capabilitiesFor("gemini", modelId.replace(/^models\//, ""));
  }

  async generate(): Promise<ImageGenerationResult> {
    throw new ImageGenerationError("not_enabled", "Gemini image generation is not enabled yet.");
  }
}
