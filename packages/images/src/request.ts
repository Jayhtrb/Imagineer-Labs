import { z } from "zod";
import { resolveSize } from "./capabilities";
import { ImageGenerationError } from "./errors";
import {
  ASPECT_RATIOS,
  IMAGE_FORMATS,
  IMAGE_QUALITIES,
  type ImageGenerationInput,
  type ImageModelCapabilities,
  type ImageProviderId,
  type NormalizedImageRequest,
} from "./types";

export const MAX_CANDIDATES = 8;

const settingValue = z.union([z.string().max(200), z.number().finite(), z.boolean()]);

/** Shape validation for an image request (capability checks happen in `normalizeRequest`). */
export const imageRequestSchema = z.object({
  model: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1, "Describe the image.").max(4000),
  negativePrompt: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((v) => v || undefined),
  aspectRatio: z.enum(ASPECT_RATIOS).default("16:9"),
  candidates: z.number().int().min(1).max(MAX_CANDIDATES).default(1),
  quality: z.enum(IMAGE_QUALITIES).default("standard"),
  outputFormat: z.enum(IMAGE_FORMATS).default("png"),
  seed: z.number().int().min(0).max(2_147_483_647).optional(),
  providerSettings: z
    .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/), settingValue)
    .refine((v) => Object.keys(v).length <= 20, "Too many provider settings.")
    .default({}),
});

/**
 * Validates a request and fits it to a model's declared capabilities. Hard
 * incompatibilities throw `ImageGenerationError`; soft ones (more candidates
 * than the model allows, an unsupported negative prompt or quality) are
 * adjusted and reported in `warnings` so the user sees exactly what was sent.
 */
export function normalizeRequest(
  provider: ImageProviderId,
  input: ImageGenerationInput,
  capabilities: ImageModelCapabilities | null,
): NormalizedImageRequest {
  const parsed = imageRequestSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ImageGenerationError(
      "invalid_request",
      `${issue?.path.join(".") || "request"}: ${issue?.message ?? "invalid"}`,
    );
  }
  if (!capabilities) {
    throw new ImageGenerationError(
      "unsupported",
      `"${parsed.data.model}" isn't a known image model.`,
    );
  }
  const r = parsed.data;
  const warnings: string[] = [];

  if (r.prompt.length > capabilities.maxPromptLength) {
    throw new ImageGenerationError(
      "invalid_request",
      `This model accepts prompts up to ${capabilities.maxPromptLength} characters.`,
    );
  }
  if (
    capabilities.formatControl === "exact" &&
    !capabilities.outputFormats.includes(r.outputFormat)
  ) {
    throw new ImageGenerationError(
      "unsupported",
      `This model can't output ${r.outputFormat.toUpperCase()} (supports ${capabilities.outputFormats.join(", ")}).`,
    );
  }
  if (capabilities.formatControl === "provider") {
    warnings.push(
      `This model chooses the output format (${capabilities.outputFormats.map((f) => f.toUpperCase()).join(" or ")}); the actual format is recorded.`,
    );
  }
  for (const [key, value] of Object.entries(r.providerSettings)) {
    const spec = capabilities.settings[key];
    if (!spec) throw new ImageGenerationError("unsupported", `Unknown provider setting "${key}".`);
    if ("values" in spec) {
      if (typeof value !== "string" || !spec.values.includes(value))
        throw new ImageGenerationError(
          "invalid_request",
          `"${key}" must be one of ${spec.values.join(", ")}.`,
        );
    } else if (
      typeof value !== "number" ||
      value < spec.min ||
      value > spec.max ||
      (spec.integer && !Number.isInteger(value))
    ) {
      throw new ImageGenerationError(
        "invalid_request",
        `"${key}" must be ${spec.integer ? "a whole number" : "a number"} from ${spec.min} to ${spec.max}.`,
      );
    }
  }

  let candidates = r.candidates;
  if (candidates > capabilities.maxCandidates) {
    warnings.push(
      `This model returns at most ${capabilities.maxCandidates} image(s) per request; asking for ${capabilities.maxCandidates}.`,
    );
    candidates = capabilities.maxCandidates;
  }
  let negativePrompt = r.negativePrompt ?? null;
  if (negativePrompt && !capabilities.negativePrompt) {
    warnings.push("This model doesn't take a negative prompt; it was not sent.");
    negativePrompt = null;
  }
  let quality = r.quality;
  if (!capabilities.qualities.includes(quality)) {
    const fallback = capabilities.qualities.includes("standard")
      ? "standard"
      : capabilities.qualities[0]!;
    warnings.push(`Quality "${quality}" isn't available; using "${fallback}".`);
    quality = fallback;
  }
  let seed = r.seed ?? null;
  if (seed !== null && !capabilities.seed) {
    warnings.push("This model doesn't accept a seed; results won't be reproducible.");
    seed = null;
  }
  let resolved;
  try {
    resolved = resolveSize(r.aspectRatio, capabilities);
  } catch (e) {
    throw new ImageGenerationError("unsupported", (e as Error).message);
  }
  const { size, aspectRatio, exact } = resolved;
  if (!exact) {
    warnings.push(
      `Closest supported shape is ${aspectRatio === r.aspectRatio ? `${size.width}×${size.height}` : aspectRatio}; the image may need cropping to ${r.aspectRatio}.`,
    );
  }

  return {
    provider,
    model: r.model,
    prompt: r.prompt,
    negativePrompt,
    aspectRatio: r.aspectRatio,
    size,
    candidates,
    quality,
    outputFormat: r.outputFormat,
    seed,
    providerSettings: r.providerSettings,
    warnings,
  };
}
