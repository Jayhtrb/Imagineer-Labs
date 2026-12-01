import { ProviderError } from "../errors";
import { joinUrl, requestJson } from "../http";
import type { DiscoveredModel, ProviderRequestContext } from "../types";
import { BaseAdapter, sortModels } from "./base";

export interface ElevenLabsModel {
  model_id?: unknown;
  name?: unknown;
  can_do_text_to_speech?: unknown;
  max_characters_request_subscribed_user?: unknown;
}

/** API Hub adapter: verifies the key and lists text-to-speech models. */
export class ElevenLabsAdapter extends BaseAdapter {
  readonly id = "elevenlabs" as const;

  async listModels(ctx: ProviderRequestContext): Promise<DiscoveredModel[]> {
    const body = await requestJson<ElevenLabsModel[]>(ctx, joinUrl(ctx.baseUrl, "models"), {
      headers: { "xi-api-key": ctx.apiKey },
    });
    if (!Array.isArray(body))
      throw new ProviderError("error", "ElevenLabs returned an unexpected model list.");
    return sortModels(
      body.flatMap((m) =>
        typeof m.model_id === "string" && m.can_do_text_to_speech !== false
          ? [
              {
                id: m.model_id,
                displayName: typeof m.name === "string" ? m.name : undefined,
                ownedBy: "elevenlabs",
              },
            ]
          : [],
      ),
    );
  }
}
