import type { ImageGenerationResult } from "./types";

/**
 * Usage for the API Hub ledger (`api_usage_events`, unit "images"). The image
 * count is recorded; cost is only ever computed from a price the workspace
 * has configured — we never invent image prices. Without one the event is
 * stored as unpriced (`cost_usd` null).
 */
export interface ImageUsage {
  operation: string;
  unit: "images";
  images: number;
  succeeded: boolean;
}

export const IMAGE_USAGE_OPERATION = "images.generate";

export function imageUsage(
  result: Pick<ImageGenerationResult, "usage"> | null,
  succeeded: boolean,
): ImageUsage {
  return {
    operation: IMAGE_USAGE_OPERATION,
    unit: "images",
    images: succeeded && result ? Math.max(0, Math.floor(result.usage.images)) : 0,
    succeeded,
  };
}
