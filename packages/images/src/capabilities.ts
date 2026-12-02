import type {
  AspectRatio,
  Dimensions,
  ImageModelCapabilities,
  ImageModelInfo,
  ImageProviderId,
} from "./types";

/** Numeric value of an aspect ratio ("16:9" → 1.777…). */
export function ratioValue(aspect: AspectRatio): number {
  const [w, h] = aspect.split(":").map(Number);
  return w! / h!;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Picks the pixel size to request for an aspect ratio:
 * - fixed sizes: the allowed size whose ratio is closest (ties → larger area);
 * - aspect ratios: the closest supported ratio at the model's nominal long edge.
 */
export function resolveSize(
  aspect: AspectRatio,
  capabilities: ImageModelCapabilities,
): { size: Dimensions; aspectRatio: AspectRatio; exact: boolean } {
  const target = ratioValue(aspect);
  const sizing = capabilities.sizing;
  if (sizing.mode === "fixed_sizes") {
    const best = [...sizing.sizes].sort(
      (a, b) =>
        Math.abs(Math.log(a.width / a.height / target)) -
          Math.abs(Math.log(b.width / b.height / target)) ||
        b.width * b.height - a.width * a.height,
    )[0]!;
    const exact = Math.abs(best.width / best.height - target) < 0.01;
    return { size: { width: best.width, height: best.height }, aspectRatio: aspect, exact };
  }
  if (sizing.mode === "custom") {
    const m = sizing.multipleOf;
    const snap = (n: number) => Math.max(m, Math.round(n / m) * m);
    const r = Math.min(sizing.maxAspect, Math.max(1 / sizing.maxAspect, target));
    let long = sizing.nominalLongEdge;
    let size =
      r >= 1
        ? { width: snap(long), height: snap(long / r) }
        : { width: snap(long * r), height: snap(long) };
    // Grow until the minimum pixel count is met, staying inside every limit.
    while (size.width * size.height < sizing.minPixels && long < sizing.maxLongEdge) {
      long += m;
      size =
        r >= 1
          ? { width: snap(long), height: snap(long / r) }
          : { width: snap(long * r), height: snap(long) };
    }
    const longEdge = Math.max(size.width, size.height);
    const shortEdge = Math.min(size.width, size.height);
    if (
      longEdge > sizing.maxLongEdge ||
      shortEdge > sizing.maxShortEdge ||
      size.width * size.height > sizing.maxPixels
    )
      throw new Error("No size within the model's limits matches this aspect ratio.");
    return { size, aspectRatio: aspect, exact: Math.abs(size.width / size.height - target) < 0.01 };
  }
  const supported = [...sizing.aspectRatios].sort(
    (a, b) =>
      Math.abs(Math.log(ratioValue(a) / target)) - Math.abs(Math.log(ratioValue(b) / target)),
  )[0]!;
  const r = ratioValue(supported);
  const long = sizing.nominalLongEdge;
  const size =
    r >= 1
      ? { width: even(long), height: even(long / r) }
      : { width: even(long * r), height: even(long) };
  return { size, aspectRatio: supported, exact: supported === aspect };
}

/**
 * Capability profiles, matched by exact model id. Every value comes from the
 * providers' published API documentation as of DOCS_CHECKED_ON; options the
 * docs don't confirm for a model are left out (a conservative subset), never
 * guessed. Models the docs list as shut down or retired are not exposed:
 * OpenAI gpt-image-1 (shut down 2026-10-23), gpt-image-1-mini and
 * gpt-image-1.5 (status unconfirmed), dall-e-2/3 (legacy "retired image
 * models"), and Google Imagen (shut down).
 */
export const DOCS_CHECKED_ON = "2026-12-02";

interface Profile {
  provider: ImageProviderId;
  match: RegExp;
  label: (id: string) => string;
  capabilities: ImageModelCapabilities;
}

const OPENAI_STANDARD_SIZES = [
  { width: 1024, height: 1024 },
  { width: 1536, height: 1024 },
  { width: 1024, height: 1536 },
];

/** OpenAI GPT image models share these documented options. */
function openai(sizing: ImageModelCapabilities["sizing"]): ImageModelCapabilities {
  return {
    sizing,
    // The API allows n up to 10; Imagineer caps proposals at 8.
    maxCandidates: 8,
    // gif/svg are also offered by the API but aren't raster formats we accept.
    outputFormats: ["png", "jpeg", "webp"],
    formatControl: "exact",
    // Normalized draft/standard/high → API low/medium/high.
    qualities: ["draft", "standard", "high"],
    negativePrompt: false,
    seed: false,
    transparentBackground: true,
    // The API accepts up to 32,000 characters; Imagineer prompts are capped at 4,000.
    maxPromptLength: 4000,
    settings: {
      background: { values: ["auto", "opaque", "transparent"] },
      moderation: { values: ["auto", "low"] },
      outputCompression: { min: 0, max: 100, integer: true },
    },
    verified: true,
    docsCheckedOn: DOCS_CHECKED_ON,
  };
}

/** Gemini native image models ("Nano Banana") via generateContent. */
function gemini(imageSizes: readonly string[] | null): ImageModelCapabilities {
  return {
    sizing: {
      mode: "aspect_ratios",
      // Every Imagineer ratio is in each model's documented list.
      aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "4:5", "3:2", "2:3"],
      // Nominal only (1K tier); the real size is read from the returned bytes.
      nominalLongEdge: 1024,
    },
    // One image per request on Gemini 3+ (candidateCount unsupported); the
    // adapter makes up to this many sequential requests.
    maxCandidates: 4,
    outputFormats: ["png", "jpeg"],
    formatControl: "provider",
    qualities: ["standard"],
    negativePrompt: false,
    seed: false,
    transparentBackground: false,
    maxPromptLength: 4000,
    settings: imageSizes ? { imageSize: { values: imageSizes } } : {},
    verified: true,
    docsCheckedOn: DOCS_CHECKED_ON,
  };
}

const PROFILES: Profile[] = [
  {
    // Custom WxH sizes are documented for gpt-image-2 and gpt-image-2.5.
    provider: "openai",
    match: /^gpt-image-2(-2026-04-21)?$/,
    label: (id) => `OpenAI ${id}`,
    capabilities: openai({
      mode: "custom",
      multipleOf: 16,
      maxLongEdge: 3840,
      maxShortEdge: 2160,
      minPixels: 655_360,
      maxPixels: 8_294_400,
      maxAspect: 3,
      nominalLongEdge: 1536,
    }),
  },
  {
    provider: "openai",
    match: /^gpt-image-2\.5-(sunburst|flare)(-2026-09-08)?$/,
    label: (id) => `OpenAI ${id}`,
    capabilities: openai({
      mode: "custom",
      multipleOf: 16,
      maxLongEdge: 3840,
      maxShortEdge: 2160,
      minPixels: 655_360,
      maxPixels: 8_294_400,
      maxAspect: 3,
      nominalLongEdge: 1536,
    }),
  },
  {
    // Custom sizes aren't documented for 2.6 or chatgpt-image-latest: standard sizes only.
    provider: "openai",
    match: /^gpt-image-2\.6-(sunburst|flare)$/,
    label: (id) => `OpenAI ${id}`,
    capabilities: openai({ mode: "fixed_sizes", sizes: OPENAI_STANDARD_SIZES }),
  },
  {
    provider: "openai",
    match: /^chatgpt-image-latest$/,
    label: () => "OpenAI chatgpt-image-latest",
    capabilities: openai({ mode: "fixed_sizes", sizes: OPENAI_STANDARD_SIZES }),
  },
  {
    provider: "gemini",
    match: /^gemini-nano-banana-2\.1$/,
    label: () => "Google Nano Banana 2.1",
    capabilities: gemini(["1K", "2K", "4K"]),
  },
  {
    provider: "gemini",
    match: /^gemini-3\.1-flash-image$/,
    label: () => "Google Nano Banana 2",
    capabilities: gemini(["512", "1K", "2K", "4K"]),
  },
  // Size tiers aren't documented for Flash Lite; it uses the provider default.
  {
    provider: "gemini",
    match: /^gemini-3\.1-flash-lite-image$/,
    label: () => "Google Nano Banana 2 Lite",
    capabilities: gemini(null),
  },
  {
    provider: "gemini",
    match: /^gemini-3-pro-image$/,
    label: () => "Google Nano Banana Pro",
    capabilities: gemini(["1K", "2K", "4K"]),
  },
  // Legacy: fixed sizes, no size tier.
  {
    provider: "gemini",
    match: /^gemini-2\.5-flash-image$/,
    label: () => "Google Nano Banana (legacy)",
    capabilities: gemini(null),
  },
  {
    provider: "mock",
    match: /^mock-image-/,
    label: () => "Offline image generator (mock)",
    capabilities: {
      sizing: {
        mode: "aspect_ratios",
        aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "4:5", "3:2", "2:3"],
        nominalLongEdge: 512,
      },
      maxCandidates: 4,
      outputFormats: ["png"],
      formatControl: "exact",
      qualities: ["draft", "standard", "high"],
      negativePrompt: true,
      seed: true,
      transparentBackground: false,
      maxPromptLength: 4000,
      settings: { style: { values: ["soft", "bold"] } },
      verified: true,
    },
  },
];

export function capabilitiesFor(
  provider: ImageProviderId,
  modelId: string,
): ImageModelCapabilities | null {
  // Gemini lists models as "models/<id>"; profiles match the bare id.
  const bare = modelId.replace(/^models\//, "");
  return PROFILES.find((p) => p.provider === provider && p.match.test(bare))?.capabilities ?? null;
}

/**
 * Discovery: filters the model ids the API Hub already discovered for a
 * connection down to image models we have a capability profile for. No
 * network calls — the API Hub's model list is the source of truth.
 */
export function discoverImageModels(
  provider: ImageProviderId,
  modelIds: readonly string[],
): ImageModelInfo[] {
  const seen = new Set<string>();
  const out: ImageModelInfo[] = [];
  for (const id of modelIds) {
    const bare = id.replace(/^models\//, "");
    if (seen.has(bare)) continue;
    const profile = PROFILES.find((p) => p.provider === provider && p.match.test(bare));
    if (!profile) continue;
    seen.add(bare);
    out.push({
      provider,
      id: bare,
      label: profile.label(bare),
      capabilities: profile.capabilities,
    });
  }
  return out;
}
