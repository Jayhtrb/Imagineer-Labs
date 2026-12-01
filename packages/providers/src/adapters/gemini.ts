import { ProviderError } from "../errors";
import { getJson, joinUrl } from "../http";
import type { DiscoveredModel, ProviderRequestContext } from "../types";
import { BaseAdapter, sortModels } from "./base";

interface GeminiModelPage {
  models?: Array<{
    name?: unknown;
    displayName?: unknown;
    inputTokenLimit?: unknown;
  }>;
  nextPageToken?: string;
}

const MAX_PAGES = 10;

export class GeminiAdapter extends BaseAdapter {
  readonly id = "gemini" as const;

  async listModels(ctx: ProviderRequestContext): Promise<DiscoveredModel[]> {
    const models: DiscoveredModel[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ pageSize: "1000" });
      if (pageToken) query.set("pageToken", pageToken);
      // The key is sent as a header (not a query parameter) so it never appears in URLs or logs.
      const body: GeminiModelPage = await getJson<GeminiModelPage>(
        ctx,
        `${joinUrl(ctx.baseUrl, "models")}?${query}`,
        { "x-goog-api-key": ctx.apiKey },
      );
      if (!body || !Array.isArray(body.models)) {
        throw new ProviderError("error", "Gemini returned an unexpected model list.");
      }
      for (const m of body.models) {
        if (typeof m.name !== "string") continue;
        models.push({
          id: m.name.replace(/^models\//, ""),
          displayName: typeof m.displayName === "string" ? m.displayName : undefined,
          contextWindow: typeof m.inputTokenLimit === "number" ? m.inputTokenLimit : undefined,
          ownedBy: "google",
        });
      }
      if (!body.nextPageToken) break;
      pageToken = body.nextPageToken;
    }

    return sortModels(models);
  }
}
