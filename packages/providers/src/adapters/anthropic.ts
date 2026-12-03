import { ProviderError } from "../errors";
import { getJson, joinUrl, requestJson } from "../http";
import type {
  ChatMessage,
  ChatRequest,
  ChatResult,
  DiscoveredModel,
  ProviderRequestContext,
} from "../types";
import { BaseAdapter, sortModels } from "./base";

export const ANTHROPIC_VERSION = "2023-06-01";

interface AnthropicModelPage {
  data?: Array<{ id?: unknown; display_name?: unknown }>;
  has_more?: boolean;
  last_id?: string | null;
}

const MAX_PAGES = 10;

interface AnthropicMessageResponse {
  model?: unknown;
  content?: Array<{ type?: unknown; text?: unknown }>;
  stop_reason?: unknown;
  usage?: { input_tokens?: unknown; output_tokens?: unknown };
}

/** Anthropic content blocks are typed more narrowly than the shared parts. */
type AnthropicContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

/**
 * Maps provider-neutral message content to Anthropic's `messages[].content`
 * shape. String content is passed through unchanged (the shorthand Anthropic
 * accepts); arrays become explicit typed blocks.
 */
function toAnthropicContent(content: ChatMessage["content"]): string | AnthropicContentBlock[] {
  if (typeof content === "string") return content;
  return content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : {
          type: "image",
          source: { type: "base64", media_type: part.mimeType, data: part.base64 },
        },
  );
}

export class AnthropicAdapter extends BaseAdapter {
  readonly id = "anthropic" as const;

  /** `POST /v1/messages`. JSON output is requested through the prompt. */
  async chat(ctx: ProviderRequestContext, request: ChatRequest): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxTokens ?? 4096,
      messages: request.messages.map((m) => ({
        role: m.role,
        content: toAnthropicContent(m.content),
      })),
    };
    if (request.system) body.system = request.system;
    if (request.temperature !== undefined) body.temperature = request.temperature;

    const response = await requestJson<AnthropicMessageResponse>(
      { ...ctx, timeoutMs: ctx.timeoutMs ?? 120_000 },
      joinUrl(ctx.baseUrl, "messages"),
      {
        method: "POST",
        headers: { "x-api-key": ctx.apiKey, "anthropic-version": ANTHROPIC_VERSION },
        body,
      },
    );
    const text = (response.content ?? [])
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join("");
    if (!text) throw new ProviderError("error", "The model returned an empty response.");
    return {
      text,
      model: typeof response.model === "string" ? response.model : request.model,
      inputTokens: Number(response.usage?.input_tokens) || 0,
      outputTokens: Number(response.usage?.output_tokens) || 0,
      finishReason:
        typeof response.stop_reason === "string" ? response.stop_reason.toLowerCase() : undefined,
    };
  }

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
