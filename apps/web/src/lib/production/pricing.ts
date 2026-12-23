import "server-only";

import { estimateCostUsd, findPrice, type ProviderId } from "@imagineer/providers";
import type { DB } from "@/lib/video/service";
import type { UsageRecord } from "@imagineer/production";

export type UsageUnit = UsageRecord["unit"];

export interface UsageCostInput {
  provider: string;
  model: string | null;
  unit: UsageUnit;
  input: number;
  output: number;
}

/**
 * Estimated cost for one usage record, using the same pricing table and rules
 * as the API Hub usage ledger. Returns null when nothing is configured for the
 * provider/model/unit — we never guess a price.
 */
export async function estimateUsageCost(db: DB, input: UsageCostInput): Promise<number | null> {
  if (input.unit === "images" || !input.model) return null;
  if (input.input <= 0 && input.output <= 0) return null;
  const { data } = await db
    .from("api_model_pricing")
    .select("model_pattern, input_per_million_usd, output_per_million_usd")
    .eq("provider", input.provider as ProviderId)
    .eq("unit", input.unit)
    .lte("effective_from", new Date().toISOString().slice(0, 10))
    .order("effective_from", { ascending: false });
  const price = findPrice(
    input.model,
    (data ?? []).map((row) => ({
      modelPattern: row.model_pattern,
      inputPerMillionUsd: Number(row.input_per_million_usd),
      outputPerMillionUsd: Number(row.output_per_million_usd),
    })),
  );
  return estimateCostUsd({ inputTokens: input.input, outputTokens: input.output }, price);
}
