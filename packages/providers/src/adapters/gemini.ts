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

interface GeminiModelPage {
  models?: Array<{
    name?: unknown;
    displayName?: unknown;
    inputTokenLimit?: unknown;
  }>;
  nextPageToken?: string;
}

const MAX_PAGES = 10;

interface GeminiGenerateResponse {
  modelVersion?: unknown;
  candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> }; finishReason?: unknown }>;
  usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown };
}

/**
 * Maps provider-neutral message content to Gemini `parts`. String content
 * becomes a single text part; image parts become `inlineData`.
 */
function toGeminiParts(
  content: ChatMessage["content"],
): Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> {
  if (typeof content === "string") return [{ text: content }];
  return content.map((part) =>
    part.type === "text"
      ? { text: part.text }
      : { inlineData: { mimeType: part.mimeType, data: part.base64 } },
  );
}

export class GeminiAdapter extends BaseAdapter {
  readonly id = "gemini" as const;

  /** `POST /v1beta/models/{model}:generateContent`, with JSON output via responseMimeType. */
  async chat(ctx: ProviderRequestContext, request: ChatRequest): Promise<ChatResult> {
    const generationConfig: Record<string, unknown> = {};
    if (request.json) generationConfig.responseMimeType = "application/json";
    if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
    if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens;
    const body: Record<string, unknown> = {
      contents: request.messages.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: toGeminiParts(m.content),
      })),
      generationConfig,
    };
    if (request.system) body.systemInstruction = { parts: [{ text: request.system }] };

    const model = request.model.replace(/^models\//, "");
    const response = await requestJson<GeminiGenerateResponse>(
      { ...ctx, timeoutMs: ctx.timeoutMs ?? 120_000 },
      joinUrl(ctx.baseUrl, `models/${encodeURIComponent(model)}:generateContent`),
      { method: "POST", headers: { "x-goog-api-key": ctx.apiKey }, body },
    );
    const candidate = response.candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      .map((p) => (typeof p.text === "string" ? p.text : ""))
      .join("");
    if (!text) throw new ProviderError("error", "The model returned an empty response.");
    return {
      text,
      model: typeof response.modelVersion === "string" ? response.modelVersion : model,
      inputTokens: Number(response.usageMetadata?.promptTokenCount) || 0,
      outputTokens: Number(response.usageMetadata?.candidatesTokenCount) || 0,
      finishReason:
        typeof candidate?.finishReason === "string"
          ? candidate.finishReason.toLowerCase()
          : undefined,
    };
  }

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
