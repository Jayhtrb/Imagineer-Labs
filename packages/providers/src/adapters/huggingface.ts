import { getJson } from "../http";
import type { DiscoveredModel, ProviderRequestContext } from "../types";
import { OpenAICompatibleAdapter } from "./openai-compatible";

export const HUGGINGFACE_WHOAMI_URL = "https://huggingface.co/api/whoami-v2";

/**
 * The Hugging Face router's model list does not prove a token is valid, so the
 * token is verified against `whoami-v2` before listing router models.
 */
export class HuggingFaceAdapter extends OpenAICompatibleAdapter {
  constructor(private readonly whoamiUrl = HUGGINGFACE_WHOAMI_URL) {
    super("huggingface");
  }

  async listModels(ctx: ProviderRequestContext): Promise<DiscoveredModel[]> {
    await getJson<unknown>(ctx, this.whoamiUrl, { authorization: `Bearer ${ctx.apiKey}` });
    return super.listModels(ctx);
  }
}
