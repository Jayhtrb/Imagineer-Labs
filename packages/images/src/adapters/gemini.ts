import { joinUrl, requestJson } from "@imagineer/providers";
import { capabilitiesFor } from "../capabilities";
import { ImageGenerationError } from "../errors";
import type {
  GeneratedImage,
  ImageGenerationResult,
  ImageProvider,
  ImageRequestContext,
  NormalizedImageRequest,
} from "../types";
import {
  decodeBase64Image,
  fromTransportError,
  IMAGE_REQUEST_TIMEOUT_MS,
  isRecord,
  num,
  str,
} from "./shared";

/**
 * Gemini native image models ("Nano Banana") via
 * `POST {base}/models/{model}:generateContent`, per the Gemini API reference
 * checked on 2026-12-02 (GenerationConfig.responseModalities / imageConfig,
 * Candidate.finishReason, PromptFeedback.blockReason). Imagen is shut down
 * and not supported. Credentials come from the workspace's API Hub Gemini
 * connection (`x-goog-api-key`).
 *
 * Gemini 3+ models don't support several candidates per request, so the
 * adapter makes one request per image, in sequence, and stops at the first
 * failure (keeping images already generated — they were billed).
 */

const BLOCKING_FINISH = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "IMAGE_PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "RECITATION",
  "IMAGE_RECITATION",
]);

export interface GeminiImageRequestBody {
  contents: { role: "user"; parts: { text: string }[] }[];
  generationConfig: {
    responseModalities: ["TEXT", "IMAGE"];
    imageConfig: { aspectRatio: string; imageSize?: string };
  };
}

export function buildGeminiRequest(request: NormalizedImageRequest): GeminiImageRequestBody {
  const imageSize = request.providerSettings.imageSize;
  return {
    contents: [{ role: "user", parts: [{ text: request.prompt }] }],
    generationConfig: {
      // The documented default (text + image); text parts are ignored.
      responseModalities: ["TEXT", "IMAGE"],
      imageConfig: {
        aspectRatio: request.aspectRatio,
        ...(typeof imageSize === "string" ? { imageSize } : {}),
      },
    },
  };
}

interface ParsedResponse {
  images: GeneratedImage[];
  usage: Record<string, number>;
  responseId?: string;
  modelVersion?: string;
  finishReason?: string;
}

/** Normalizes one untrusted generateContent response. Exported for contract tests. */
export function parseGeminiResponse(json: unknown): ParsedResponse {
  if (!isRecord(json))
    throw new ImageGenerationError("invalid_response", "The provider's response wasn't an object.");
  const feedback = isRecord(json.promptFeedback) ? json.promptFeedback : {};
  const blockReason = str(feedback.blockReason, 60);
  if (blockReason && blockReason !== "BLOCK_REASON_UNSPECIFIED")
    throw new ImageGenerationError(
      "content_policy",
      `The provider blocked this prompt (${blockReason}).`,
    );
  if (!Array.isArray(json.candidates) || json.candidates.length === 0)
    throw new ImageGenerationError("invalid_response", "The provider returned no candidates.");
  const candidate = json.candidates[0];
  if (!isRecord(candidate))
    throw new ImageGenerationError(
      "invalid_response",
      "The provider returned a malformed candidate.",
    );
  const finishReason = str(candidate.finishReason, 60);

  const parts =
    isRecord(candidate.content) && Array.isArray(candidate.content.parts)
      ? candidate.content.parts
      : [];
  const images: GeneratedImage[] = [];
  let textParts = 0;
  for (const part of parts) {
    if (!isRecord(part)) continue;
    const inline = isRecord(part.inlineData) ? part.inlineData : null;
    if (inline) {
      const mime = str(inline.mimeType, 60) ?? null;
      if (mime && !mime.startsWith("image/")) continue; // e.g. audio: not ours
      images.push({ data: decodeBase64Image(inline.data), declaredMimeType: mime });
    } else if (typeof part.text === "string") {
      textParts++;
    }
  }

  if (images.length === 0) {
    if (finishReason && BLOCKING_FINISH.has(finishReason))
      throw new ImageGenerationError(
        "content_policy",
        `The provider declined to generate this image (${finishReason}).`,
      );
    throw new ImageGenerationError(
      "no_image",
      textParts > 0
        ? "The model replied with text instead of an image."
        : `The model returned no image${finishReason ? ` (${finishReason})` : ""}.`,
    );
  }

  const meta = isRecord(json.usageMetadata) ? json.usageMetadata : {};
  const usage: Record<string, number> = {};
  for (const [key, field] of [
    ["prompt_tokens", "promptTokenCount"],
    ["candidates_tokens", "candidatesTokenCount"],
    ["thoughts_tokens", "thoughtsTokenCount"],
    ["total_tokens", "totalTokenCount"],
  ] as const) {
    const value = num(meta[field]);
    if (value !== undefined) usage[key] = value;
  }
  if (Array.isArray(meta.candidatesTokensDetails)) {
    for (const d of meta.candidatesTokensDetails) {
      if (isRecord(d) && d.modality === "IMAGE" && num(d.tokenCount) !== undefined)
        usage.output_image_tokens = (usage.output_image_tokens ?? 0) + num(d.tokenCount)!;
    }
  }
  return {
    images,
    usage,
    responseId: str(json.responseId, 120),
    modelVersion: str(json.modelVersion, 120),
    finishReason,
  };
}

export class GeminiImageAdapter implements ImageProvider {
  readonly id = "gemini" as const;
  readonly label = "Google Gemini";
  readonly apiProvider = "gemini" as const;
  readonly live: boolean;

  constructor(options: { live?: boolean } = {}) {
    this.live = options.live ?? false;
  }

  isImageModel(modelId: string) {
    return capabilitiesFor("gemini", modelId.replace(/^models\//, "")) !== null;
  }

  capabilities(modelId: string) {
    return capabilitiesFor("gemini", modelId.replace(/^models\//, ""));
  }

  async generate(
    ctx: ImageRequestContext,
    request: NormalizedImageRequest,
  ): Promise<ImageGenerationResult> {
    if (!this.live)
      throw new ImageGenerationError("not_enabled", "Gemini image generation is not enabled.");
    const model = request.model.replace(/^models\//, "");
    if (!this.capabilities(model))
      throw new ImageGenerationError(
        "unsupported",
        `"${model}" isn't a supported Gemini image model.`,
      );
    const url = joinUrl(ctx.baseUrl, `models/${encodeURIComponent(model)}:generateContent`);
    const body = buildGeminiRequest(request);

    const images: GeneratedImage[] = [];
    const usage: Record<string, number> = {};
    const responseIds: string[] = [];
    let modelVersion: string | undefined;
    let requests = 0;
    let stoppedEarly: string | undefined;

    while (images.length < request.candidates) {
      requests++;
      try {
        const json = await requestJson<unknown>(
          { ...ctx, timeoutMs: ctx.timeoutMs ?? IMAGE_REQUEST_TIMEOUT_MS },
          url,
          { method: "POST", headers: { "x-goog-api-key": ctx.apiKey }, body },
        );
        const parsed = parseGeminiResponse(json);
        images.push(...parsed.images.slice(0, request.candidates - images.length));
        for (const [k, v] of Object.entries(parsed.usage)) usage[k] = (usage[k] ?? 0) + v;
        if (parsed.responseId) responseIds.push(parsed.responseId);
        modelVersion ??= parsed.modelVersion;
      } catch (error) {
        const normalized = fromTransportError(error);
        if (images.length === 0) throw normalized;
        // Keep what was already generated (and billed); report the rest as missing.
        stoppedEarly = normalized.code;
        break;
      }
    }

    return {
      provider: "gemini",
      model,
      images,
      requested: request.candidates,
      usage: {
        images: images.length,
        inputTokens: usage.prompt_tokens,
        outputTokens: usage.candidates_tokens,
        details: usage,
        requests,
      },
      metadata: {
        requestId: responseIds[0],
        extra: {
          ...(modelVersion ? { modelVersion } : {}),
          ...(responseIds.length > 1 ? { responseIds: responseIds.join(",").slice(0, 500) } : {}),
          ...(stoppedEarly ? { stoppedEarly } : {}),
          // Stated in Google's documentation, not in the response itself.
          providerDocumentedWatermark: "SynthID",
        },
      },
      licence: null,
    };
  }
}
