import type { UsageRecord } from "./schema";

/** Token price in USD per million tokens (mirrors api_model_pricing). */
export interface TokenPrice {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

/**
 * Estimated cost for token usage, or null when no price is known. Never
 * guesses a price for images/characters/seconds.
 */
export function estimateTokenCostUsd(
  usage: { input: number; output: number },
  price: TokenPrice | null | undefined,
): number | null {
  if (!price) return null;
  const input = Math.max(0, usage.input) * price.inputPerMillionUsd;
  const output = Math.max(0, usage.output) * price.outputPerMillionUsd;
  return Math.round(((input + output) / 1_000_000) * 1e6) / 1e6;
}

export interface UsageSummary {
  /** Number of usage records. */
  items: number;
  tokensIn: number;
  tokensOut: number;
  characters: number;
  images: number;
  seconds: number;
  /** Sum of known costs; null when no record carried a known cost. */
  costUsd: number | null;
  /** Records whose cost is unknown (unpriced). */
  unpriced: number;
  providers: string[];
  models: string[];
}

/** Aggregates recorded usage without inventing missing numbers. */
export function summarizeUsage(records: readonly UsageRecord[]): UsageSummary {
  let tokensIn = 0;
  let tokensOut = 0;
  let characters = 0;
  let images = 0;
  let seconds = 0;
  let cost = 0;
  let priced = 0;
  let unpriced = 0;
  const providers = new Set<string>();
  const models = new Set<string>();
  for (const record of records) {
    providers.add(record.provider);
    if (record.model) models.add(record.model);
    if (record.costUsd == null) unpriced++;
    else {
      cost += record.costUsd;
      priced++;
    }
    switch (record.unit) {
      case "tokens":
        tokensIn += record.input;
        tokensOut += record.output;
        break;
      case "characters":
        characters += record.input;
        break;
      case "images":
        images += record.output;
        break;
      case "seconds":
        seconds += record.input + record.output;
        break;
    }
  }
  return {
    items: records.length,
    tokensIn,
    tokensOut,
    characters,
    images,
    seconds,
    costUsd: priced > 0 ? Math.round(cost * 1e6) / 1e6 : null,
    unpriced,
    providers: [...providers],
    models: [...models],
  };
}
