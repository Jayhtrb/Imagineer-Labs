import type { ProviderId } from "../catalog";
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
interface OpenAIChatResponse {
  model?: unknown;
  choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

/** Providers whose chat API accepts `response_format: { type: "json_object" }`. */
const JSON_MODE: ReadonlySet<ProviderId> = new Set([
  "openai",
  "deepseek",
  "groq",
  "openai_compatible",
]);

/**
 * Maps provider-neutral message content to OpenAI's `content` shape. String
 * content is passed through unchanged; image parts become `image_url` objects
 * with a base64 data URL.
 */
function toOpenAIContent(content: ChatMessage["content"]): unknown {
  if (typeof content === "string") return content;
  return content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : {
          type: "image_url",
          image_url: { url: `data:${part.mimeType};base64,${part.base64}` },
        },
  );
}

export class OpenAICompatibleAdapter extends BaseAdapter {
  constructor(readonly id: ProviderId) {
    super();
  }

  /** `POST {baseUrl}/chat/completions` — OpenAI's chat API and its many compatible servers. */
  async chat(ctx: ProviderRequestContext, request: ChatRequest): Promise<ChatResult> {
    const messages = [
      ...(request.system ? [{ role: "system", content: request.system }] : []),
      ...request.messages.map((m) => ({ role: m.role, content: toOpenAIContent(m.content) })),
    ];
    const body: Record<string, unknown> = { model: request.model, messages };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.maxTokens !== undefined) {
      // OpenAI's newer models only accept max_completion_tokens; compatible servers expect max_tokens.
      body[this.id === "openai" ? "max_completion_tokens" : "max_tokens"] = request.maxTokens;
    }
    if (request.json && JSON_MODE.has(this.id)) body.response_format = { type: "json_object" };

    const response = await requestJson<OpenAIChatResponse>(
      { ...ctx, timeoutMs: ctx.timeoutMs ?? 120_000 },
      joinUrl(ctx.baseUrl, "chat/completions"),
      {
        method: "POST",
        headers: ctx.apiKey ? { authorization: `Bearer ${ctx.apiKey}` } : {},
        body,
      },
    );
    const choice = response.choices?.[0];
    const text = typeof choice?.message?.content === "string" ? choice.message.content : "";
    if (!text) throw new ProviderError("error", "The model returned an empty response.");
    return {
      text,
      model: typeof response.model === "string" ? response.model : request.model,
      inputTokens: Number(response.usage?.prompt_tokens) || 0,
      outputTokens: Number(response.usage?.completion_tokens) || 0,
      finishReason:
        typeof choice?.finish_reason === "string" ? choice.finish_reason.toLowerCase() : undefined,
    };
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
