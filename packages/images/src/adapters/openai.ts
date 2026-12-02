import { joinUrl, requestJson } from "@imagineer/providers";
import { capabilitiesFor } from "../capabilities";
import { ImageGenerationError } from "../errors";
import type {
  ImageFormat,
  ImageGenerationResult,
  ImageProvider,
  ImageQuality,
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
 * OpenAI Images API (`POST {base}/images/generations`), per the API reference
 * checked on 2026-12-02. GPT image models always return base64 (`b64_json`);
 * the legacy `response_format`/`url` path is never used, so we never fetch a
 * URL. Credentials come from the workspace's API Hub OpenAI connection.
 */

const QUALITY: Record<ImageQuality, string> = { draft: "low", standard: "medium", high: "high" };
const MIME: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };

export interface OpenAIImagesRequestBody {
  model: string;
  prompt: string;
  n: number;
  size: string;
  quality: string;
  output_format: ImageFormat;
  background?: string;
  moderation?: string;
  output_compression?: number;
}

/** Documented combination rules the generic normalizer can't express. */
export function validateOpenAIRequest(request: NormalizedImageRequest): void {
  const s = request.providerSettings;
  if (s.background === "transparent" && request.outputFormat === "jpeg")
    throw new ImageGenerationError(
      "invalid_request",
      "A transparent background needs PNG or WebP output.",
    );
  if (s.outputCompression !== undefined && request.outputFormat === "png")
    throw new ImageGenerationError(
      "invalid_request",
      "Output compression only applies to JPEG or WebP output.",
    );
}

export function buildOpenAIRequest(request: NormalizedImageRequest): OpenAIImagesRequestBody {
  validateOpenAIRequest(request);
  const s = request.providerSettings;
  return {
    model: request.model,
    prompt: request.prompt,
    n: request.candidates,
    size: `${request.size.width}x${request.size.height}`,
    quality: QUALITY[request.quality],
    output_format: request.outputFormat,
    ...(typeof s.background === "string" ? { background: s.background } : {}),
    ...(typeof s.moderation === "string" ? { moderation: s.moderation } : {}),
    ...(typeof s.outputCompression === "number" ? { output_compression: s.outputCompression } : {}),
  };
}

/** Normalizes an untrusted Images API response. Exported for contract tests. */
export function parseOpenAIResponse(
  json: unknown,
  request: NormalizedImageRequest,
): ImageGenerationResult {
  if (!isRecord(json) || !Array.isArray(json.data))
    throw new ImageGenerationError(
      "invalid_response",
      "The provider's response had no image list.",
    );
  if (json.data.length === 0)
    throw new ImageGenerationError("no_image", "The provider returned no images.");

  const declared = MIME[String(json.output_format ?? request.outputFormat)] ?? null;
  const images = json.data.slice(0, request.candidates).map((item) => {
    if (!isRecord(item))
      throw new ImageGenerationError(
        "invalid_response",
        "The provider returned a malformed image entry.",
      );
    if (item.b64_json === undefined && typeof item.url === "string")
      throw new ImageGenerationError(
        "invalid_response",
        "The provider returned an image URL instead of image data; URLs are never fetched.",
      );
    return {
      data: decodeBase64Image(item.b64_json),
      declaredMimeType: declared,
      revisedPrompt: str(item.revised_prompt, 4000),
    };
  });

  const usage = isRecord(json.usage) ? json.usage : {};
  const inDetails = isRecord(usage.input_tokens_details) ? usage.input_tokens_details : {};
  const outDetails = isRecord(usage.output_tokens_details) ? usage.output_tokens_details : {};
  const details: Record<string, number> = {};
  for (const [key, value] of Object.entries({
    input_tokens: num(usage.input_tokens),
    output_tokens: num(usage.output_tokens),
    total_tokens: num(usage.total_tokens),
    input_text_tokens: num(inDetails.text_tokens),
    input_image_tokens: num(inDetails.image_tokens),
    output_text_tokens: num(outDetails.text_tokens),
    output_image_tokens: num(outDetails.image_tokens),
  }))
    if (value !== undefined) details[key] = value;

  const created = num(json.created);
  const extra: Record<string, string> = {};
  for (const key of ["size", "quality", "background", "output_format"] as const) {
    const value = str(json[key], 40);
    if (value) extra[key] = value;
  }
  return {
    provider: "openai",
    model: request.model,
    images,
    requested: request.candidates,
    usage: {
      images: images.length,
      inputTokens: details.input_tokens,
      outputTokens: details.output_tokens,
      details,
      requests: 1,
    },
    metadata: {
      createdAt: created ? new Date(created * 1000).toISOString() : undefined,
      extra,
    },
    // The Images API states no licence terms in its response.
    licence: null,
  };
}

export class OpenAIImageAdapter implements ImageProvider {
  readonly id = "openai" as const;
  readonly label = "OpenAI";
  readonly apiProvider = "openai" as const;
  readonly live: boolean;

  /** `live` comes from server configuration; off by default. */
  constructor(options: { live?: boolean } = {}) {
    this.live = options.live ?? false;
  }

  /** Only models with a docs-confirmed profile count as image models. */
  isImageModel(modelId: string) {
    return capabilitiesFor("openai", modelId) !== null;
  }

  capabilities(modelId: string) {
    return capabilitiesFor("openai", modelId);
  }

  validate(request: NormalizedImageRequest) {
    validateOpenAIRequest(request);
  }

  async generate(
    ctx: ImageRequestContext,
    request: NormalizedImageRequest,
  ): Promise<ImageGenerationResult> {
    if (!this.live)
      throw new ImageGenerationError("not_enabled", "OpenAI image generation is not enabled.");
    if (!this.capabilities(request.model))
      throw new ImageGenerationError(
        "unsupported",
        `"${request.model}" isn't a supported OpenAI image model.`,
      );
    const body = buildOpenAIRequest(request);
    let json: unknown;
    try {
      json = await requestJson<unknown>(
        { ...ctx, timeoutMs: ctx.timeoutMs ?? IMAGE_REQUEST_TIMEOUT_MS },
        joinUrl(ctx.baseUrl, "images/generations"),
        { method: "POST", headers: { authorization: `Bearer ${ctx.apiKey}` }, body },
      );
    } catch (error) {
      throw fromTransportError(error);
    }
    return parseOpenAIResponse(json, request);
  }
}
