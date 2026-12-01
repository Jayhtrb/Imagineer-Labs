import { ProviderError } from "../errors";
import { getJson, joinUrl } from "../http";
import type { DiscoveredModel, ProviderRequestContext } from "../types";
import { BaseAdapter, sortModels } from "./base";

export const ANTHROPIC_VERSION = "2023-06-01";

interface AnthropicModelPage {
  data?: Array<{ id?: unknown; display_name?: unknown }>;
  has_more?: boolean;
  last_id?: string | null;
}

const MAX_PAGES = 10;

export class AnthropicAdapter extends BaseAdapter {
  readonly id = "anthropic" as const;

  async listModels(ctx: ProviderRequestContext): Promise<DiscoveredModel[]> {
    const models: DiscoveredModel[] = [];
    let afterId: string | null = null;

    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ limit: "100" });
      if (afterId) query.set("after_id", afterId);
      const body: AnthropicModelPage = await getJson<AnthropicModelPage>(
        ctx,
        `${joinUrl(ctx.baseUrl, "models")}?${query}`,
        { "x-api-key": ctx.apiKey, "anthropic-version": ANTHROPIC_VERSION },
      );
      if (!body || !Array.isArray(body.data)) {
        throw new ProviderError("error", "Anthropic returned an unexpected model list.");
      }
      for (const m of body.data) {
        if (typeof m.id === "string") {
          models.push({
            id: m.id,
            displayName: typeof m.display_name === "string" ? m.display_name : undefined,
            ownedBy: "anthropic",
          });
        }
      }
      if (!body.has_more || !body.last_id) break;
      afterId = body.last_id;
    }

    return sortModels(models);
  }
}
