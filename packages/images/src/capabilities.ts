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
 * Declared capability profiles, matched by model-id pattern. Deliberately
 * conservative and marked `verified: false` until Increment 2 checks them
 * against each provider's live API. Unknown image models get no profile and
 * can't be used until one is added.
 */
interface Profile {
  provider: ImageProviderId;
  match: RegExp;
  label: (id: string) => string;
  capabilities: ImageModelCapabilities;
}

const PROFILES: Profile[] = [
  {
    provider: "openai",
    match: /^gpt-image-/,
    label: (id) => `OpenAI ${id}`,
    capabilities: {
      sizing: {
        mode: "fixed_sizes",
        sizes: [
          { width: 1024, height: 1024 },
          { width: 1536, height: 1024 },
          { width: 1024, height: 1536 },
        ],
      },
      maxCandidates: 4,
      outputFormats: ["png", "jpeg", "webp"],
      qualities: ["draft", "standard", "high"],
      negativePrompt: false,
      seed: false,
      transparentBackground: true,
      maxPromptLength: 4000,
      settings: ["background", "moderation"],
      verified: false,
    },
  },
  {
    provider: "openai",
    match: /^dall-e-3$/,
    label: () => "OpenAI DALL·E 3",
    capabilities: {
      sizing: {
        mode: "fixed_sizes",
        sizes: [
          { width: 1024, height: 1024 },
          { width: 1792, height: 1024 },
          { width: 1024, height: 1792 },
        ],
      },
      maxCandidates: 1,
      outputFormats: ["png"],
      qualities: ["standard", "high"],
      negativePrompt: false,
      seed: false,
      transparentBackground: false,
      maxPromptLength: 4000,
      settings: ["style"],
      verified: false,
    },
  },
  {
    provider: "gemini",
    match: /^imagen-/,
    label: (id) => `Google ${id}`,
    capabilities: {
      sizing: {
        mode: "aspect_ratios",
        aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4"],
        nominalLongEdge: 1024,
      },
      maxCandidates: 4,
      outputFormats: ["png", "jpeg"],
      qualities: ["standard"],
      negativePrompt: false,
      seed: false,
      transparentBackground: false,
      maxPromptLength: 2000,
      settings: ["personGeneration"],
      verified: false,
    },
  },
  {
    provider: "gemini",
    match: /^gemini-.*image/,
    label: (id) => `Google ${id}`,
    capabilities: {
      sizing: {
        mode: "aspect_ratios",
        aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4"],
        nominalLongEdge: 1024,
      },
      maxCandidates: 1,
      outputFormats: ["png"],
      qualities: ["standard"],
      negativePrompt: false,
      seed: false,
      transparentBackground: false,
      maxPromptLength: 4000,
      settings: [],
      verified: false,
    },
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
      qualities: ["draft", "standard", "high"],
      negativePrompt: true,
      seed: true,
      transparentBackground: false,
      maxPromptLength: 4000,
      settings: ["style"],
      verified: true,
    },
  },
];

export function capabilitiesFor(
  provider: ImageProviderId,
  modelId: string,
): ImageModelCapabilities | null {
  return (
    PROFILES.find((p) => p.provider === provider && p.match.test(modelId))?.capabilities ?? null
  );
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
