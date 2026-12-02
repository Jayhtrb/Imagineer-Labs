import type { ProviderRequestContext } from "@imagineer/providers";

/**
 * Normalized image-generation contract. The Visual Asset Studio, the AI
 * Director and the Video Engine only ever see these types; each provider
 * adapter maps them to its own API. Adding a provider never changes callers.
 */

/** Image providers. Each live provider maps to an API Hub provider for credentials. */
export const IMAGE_PROVIDER_IDS = ["openai", "gemini", "mock"] as const;
export type ImageProviderId = (typeof IMAGE_PROVIDER_IDS)[number];

export const ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "4:5", "3:2", "2:3"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

/** Output formats we accept and store. Raster only — never SVG (active content). */
export const IMAGE_FORMATS = ["png", "jpeg", "webp"] as const;
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

export const IMAGE_MIME_TYPES: Record<ImageFormat, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** Provider-neutral quality tiers; adapters map them to provider values. */
export const IMAGE_QUALITIES = ["draft", "standard", "high"] as const;
export type ImageQuality = (typeof IMAGE_QUALITIES)[number];

export interface Dimensions {
  width: number;
  height: number;
}

export type SizingCapability =
  /** The model accepts only these exact sizes. */
  | { mode: "fixed_sizes"; sizes: readonly Dimensions[] }
  /** The model accepts aspect ratios and picks the pixel size itself. */
  | { mode: "aspect_ratios"; aspectRatios: readonly AspectRatio[]; nominalLongEdge: number };

export interface ImageModelCapabilities {
  sizing: SizingCapability;
  /** Candidates per request. */
  maxCandidates: number;
  outputFormats: readonly ImageFormat[];
  qualities: readonly ImageQuality[];
  negativePrompt: boolean;
  seed: boolean;
  transparentBackground: boolean;
  maxPromptLength: number;
  /** Provider settings an adapter accepts (anything else is rejected). */
  settings: readonly string[];
  /**
   * `false` until checked against the provider's live API (Increment 2).
   * Declared capabilities are conservative defaults, not guarantees.
   */
  verified: boolean;
}

export interface ImageModelInfo {
  provider: ImageProviderId;
  id: string;
  label: string;
  capabilities: ImageModelCapabilities;
}

/** What callers ask for (validated by `imageRequestSchema`). */
export interface ImageGenerationInput {
  model: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: AspectRatio;
  candidates?: number;
  quality?: ImageQuality;
  outputFormat?: ImageFormat;
  seed?: number;
  /** Provider-specific settings, limited to the model's `settings` allow-list. */
  providerSettings?: Record<string, string | number | boolean>;
}

/** A request after normalization against a model's capabilities. */
export interface NormalizedImageRequest {
  provider: ImageProviderId;
  model: string;
  prompt: string;
  negativePrompt: string | null;
  aspectRatio: AspectRatio;
  /** Size to request (exact for fixed sizes; nominal for aspect-ratio models). */
  size: Dimensions;
  candidates: number;
  quality: ImageQuality;
  outputFormat: ImageFormat;
  seed: number | null;
  providerSettings: Record<string, string | number | boolean>;
  /** Adjustments made to fit the model (e.g. clamped candidates). */
  warnings: string[];
}

/** One image as returned by a provider. The bytes are untrusted until validated. */
export interface GeneratedImage {
  data: Uint8Array;
  /** What the provider claims; checked against the real bytes. */
  declaredMimeType: string | null;
  revisedPrompt?: string;
  seed?: number;
  providerImageId?: string;
}

/**
 * Licence information is recorded only when the provider supplies it in the
 * response. We never infer or assume licence terms.
 */
export interface ProviderLicence {
  source: "provider_response";
  terms: string;
  url?: string;
}

export interface ImageGenerationResult {
  provider: ImageProviderId;
  model: string;
  images: GeneratedImage[];
  requested: number;
  usage: {
    /** Images billed/returned. */
    images: number;
    inputTokens?: number;
    outputTokens?: number;
  };
  metadata: {
    requestId?: string;
    createdAt?: string;
    /** Small scalar facts worth keeping for provenance (no secrets, no raw bodies). */
    extra?: Record<string, string | number | boolean>;
  };
  licence: ProviderLicence | null;
}

export type ImageRequestContext = ProviderRequestContext;

export interface ImageProvider {
  readonly id: ImageProviderId;
  readonly label: string;
  /** API Hub provider whose encrypted credentials this adapter uses (`null` = none). */
  readonly apiProvider: "openai" | "gemini" | null;
  /** Whether `generate` performs real provider calls. */
  readonly live: boolean;
  /** Discovery: does a model id (from the API Hub model list) generate images? */
  isImageModel(modelId: string): boolean;
  /** Declared capabilities for a model id, or null if unknown. */
  capabilities(modelId: string): ImageModelCapabilities | null;
  generate(
    ctx: ImageRequestContext,
    request: NormalizedImageRequest,
  ): Promise<ImageGenerationResult>;
}
