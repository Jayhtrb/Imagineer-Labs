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

/** Wave 1.4 cost observability: per-run/stage/provider attribution without invented prices. */
export interface CostObservabilityBucket {
  key: string;
  title: string;
  records: number;
  pricedRecords: number;
  unpricedRecords: number;
  knownCostUsd: number | null;
  tokensIn: number;
  tokensOut: number;
  characters: number;
  images: number;
  providers: string[];
  models: string[];
}

export interface CostObservability {
  /** Sum of costs derived from configured API Hub prices; null when no record is priced. */
  estimatedCostUsd: number | null;
  /** Provider-billed actual cost is not reported through the current API Hub ledger. */
  actualProviderCostUsd: null;
  pricingBasis: "api_hub_configured_prices";
  totalRecords: number;
  pricedRecords: number;
  unpricedRecords: number;
  /** True only when every usage record has a configured price. */
  allUsagePriced: boolean;
  /** Human-readable statement separating known estimates from unpriced usage. */
  note: string;
  byStage: CostObservabilityBucket[];
  byProviderModel: CostObservabilityBucket[];
}

export function buildCostObservability(input: {
  planUsage?: readonly UsageRecord[];
  planLabel?: string;
  stages: ReadonlyArray<{ key: string; title: string; usage: readonly UsageRecord[] }>;
}): CostObservability {
  const attribution: Array<{ key: string; title: string; records: UsageRecord[] }> = [
    {
      key: "director_planning",
      title: input.planLabel ?? "Director planning",
      records: [...(input.planUsage ?? [])],
    },
    ...input.stages.map((stage) => ({
      key: stage.key,
      title: stage.title,
      records: [...(stage.usage ?? [])],
    })),
  ].filter((entry) => entry.records.length > 0);

  const bucket = (
    key: string,
    title: string,
    records: readonly UsageRecord[],
  ): CostObservabilityBucket => {
    let known = 0;
    let priced = 0;
    let unpriced = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    let characters = 0;
    let images = 0;
    const providers = new Set<string>();
    const models = new Set<string>();
    for (const record of records) {
      providers.add(record.provider);
      if (record.model) models.add(record.model);
      if (record.costUsd == null) unpriced += 1;
      else {
        known += record.costUsd;
        priced += 1;
      }
      if (record.unit === "tokens") {
        tokensIn += record.input;
        tokensOut += record.output;
      } else if (record.unit === "characters") {
        characters += record.input;
      } else if (record.unit === "images") {
        images += record.output;
      }
    }
    return {
      key,
      title,
      records: records.length,
      pricedRecords: priced,
      unpricedRecords: unpriced,
      knownCostUsd: priced > 0 ? Math.round(known * 1e6) / 1e6 : null,
      tokensIn,
      tokensOut,
      characters,
      images,
      providers: [...providers],
      models: [...models],
    };
  };

  const allRecords = attribution.flatMap((entry) => entry.records);
  const pricedRecords = allRecords.filter((record) => record.costUsd != null).length;
  const unpricedRecords = allRecords.length - pricedRecords;
  const knownCost = allRecords
    .filter((record): record is UsageRecord & { costUsd: number } => record.costUsd != null)
    .reduce((total, record) => total + record.costUsd, 0);
  const estimatedCostUsd = pricedRecords > 0 ? Math.round(knownCost * 1e6) / 1e6 : null;

  const byProviderModelMap = new Map<
    string,
    { key: string; title: string; records: UsageRecord[] }
  >();
  for (const record of allRecords) {
    const key = `${record.provider}::${record.model ?? "(no model)"}`;
    const entry = byProviderModelMap.get(key) ?? {
      key,
      title: `${record.provider}${record.model ? ` / ${record.model}` : ""}`,
      records: [],
    };
    entry.records.push(record);
    byProviderModelMap.set(key, entry);
  }

  const note =
    allRecords.length === 0
      ? "No provider usage has been recorded for this production yet."
      : unpricedRecords === 0
        ? `All ${allRecords.length} usage record(s) have configured API Hub prices; estimated cost $${(estimatedCostUsd ?? 0).toFixed(6)} (pricing-based estimate, not a provider invoice).`
        : `${unpricedRecords}/${allRecords.length} usage record(s) have no configured price; ${pricedRecords > 0 ? `the $${(estimatedCostUsd ?? 0).toFixed(6)} known subtotal excludes those unpriced records and is not a total` : "known cost is unknown, not $0"} (pricing-based estimate; provider invoices are not reported).`;

  return {
    estimatedCostUsd,
    actualProviderCostUsd: null,
    pricingBasis: "api_hub_configured_prices",
    totalRecords: allRecords.length,
    pricedRecords,
    unpricedRecords,
    allUsagePriced: allRecords.length > 0 && unpricedRecords === 0,
    note,
    byStage: attribution.map((entry) => bucket(entry.key, entry.title, entry.records)),
    byProviderModel: [...byProviderModelMap.values()].map((entry) =>
      bucket(entry.key, entry.title, entry.records),
    ),
  };
}
