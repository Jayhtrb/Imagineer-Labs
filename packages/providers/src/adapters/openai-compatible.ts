import type { ProviderId } from "../catalog";
import { ProviderError } from "../errors";
import { getJson, joinUrl } from "../http";
import type { DiscoveredModel, ProviderRequestContext } from "../types";
import { BaseAdapter, sortModels } from "./base";

interface OpenAIModelList {
  data?: Array<{
    id?: unknown;
    owned_by?: unknown;
    context_window?: unknown;
    context_length?: unknown;
  }>;
}

/**
 * Adapter for the OpenAI `/models` API shape. Used by OpenAI, DeepSeek, Groq,
 * the Hugging Face router and custom OpenAI-compatible endpoints.
 */
export class OpenAICompatibleAdapter extends BaseAdapter {
  constructor(readonly id: ProviderId) {
    super();
  }

  async listModels(ctx: ProviderRequestContext): Promise<DiscoveredModel[]> {
    const body = await getJson<OpenAIModelList>(ctx, joinUrl(ctx.baseUrl, "models"), {
      authorization: `Bearer ${ctx.apiKey}`,
    });
    if (!body || !Array.isArray(body.data)) {
      throw new ProviderError(
        "error",
        "The endpoint did not return an OpenAI-compatible model list.",
      );
    }
    return sortModels(
      body.data.flatMap((m) => {
        if (typeof m.id !== "string") return [];
        const ctxWindow = m.context_window ?? m.context_length;
        return [
          {
            id: m.id,
            ownedBy: typeof m.owned_by === "string" ? m.owned_by : undefined,
            contextWindow: typeof ctxWindow === "number" ? ctxWindow : undefined,
          },
        ];
      }),
    );
  }
}
