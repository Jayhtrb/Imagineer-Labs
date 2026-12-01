/** Price for one model, in USD per 1M tokens. Mirrors `public.api_model_pricing`. */
export interface ModelPrice {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/** Rounds to 6 decimals to match the `numeric(14,6)` column. */
function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Estimated cost in USD, or `null` when no price is known. */
export function estimateCostUsd(
  usage: TokenUsage,
  price: ModelPrice | null | undefined,
): number | null {
  if (!price) return null;
  const input = Math.max(0, usage.inputTokens) * price.inputPerMillionUsd;
  const output = Math.max(0, usage.outputTokens) * price.outputPerMillionUsd;
  return round6((input + output) / 1_000_000);
}

export interface PricingRule extends ModelPrice {
  /** Exact model id, or a prefix ending in `*` (e.g. `gpt-4o*`). */
  modelPattern: string;
}

/** Picks the most specific matching rule: exact match first, then the longest prefix. */
export function findPrice(model: string, rules: readonly PricingRule[]): ModelPrice | null {
  const exact = rules.find((r) => r.modelPattern === model);
  if (exact) return exact;
  const prefixed = rules
    .filter((r) => r.modelPattern.endsWith("*") && model.startsWith(r.modelPattern.slice(0, -1)))
    .sort((a, b) => b.modelPattern.length - a.modelPattern.length);
  return prefixed[0] ?? null;
}

export interface BudgetStatus {
  spentUsd: number;
  budgetUsd: number | null;
  /** 0–1+, or null with no budget. */
  ratio: number | null;
  level: "none" | "ok" | "warning" | "exceeded";
}

export function budgetStatus(
  spentUsd: number,
  budgetUsd: number | null,
  alertThresholdPct = 80,
): BudgetStatus {
  if (budgetUsd === null || budgetUsd <= 0) {
    return { spentUsd, budgetUsd: null, ratio: null, level: "none" };
  }
  const ratio = spentUsd / budgetUsd;
  const level = ratio >= 1 ? "exceeded" : ratio * 100 >= alertThresholdPct ? "warning" : "ok";
  return { spentUsd, budgetUsd, ratio, level };
}
