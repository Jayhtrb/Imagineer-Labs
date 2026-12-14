import type { CapabilityBudgetEstimate } from "./capabilities";
import type { ProductionBudget, UsageRecord } from "./schema";

/**
 * Shared budget ledger math used by the orchestrator (stage preflight), the
 * web planner (planning/blueprint/re-plan carryover) and tests. Costs are only
 * ever summed from known `costUsd` values; unpriced usage is tracked separately
 * and is governed by `budget.allowUnknownCosts`.
 */
export interface BudgetUsageSummary {
  tokens: number;
  images: number;
  characters: number;
  seconds: number;
  knownCostUsd: number;
  /** Usage records with a quantity but no verified cost. */
  unpricedCount: number;
  unpricedProviders: string[];
  recordCount: number;
}

export function summarizeBudgetUsage(usage: readonly UsageRecord[]): BudgetUsageSummary {
  let tokens = 0;
  let images = 0;
  let characters = 0;
  let seconds = 0;
  let knownCostUsd = 0;
  let unpricedCount = 0;
  const unpricedProviders = new Set<string>();
  for (const record of usage) {
    const quantity = (record.input ?? 0) + (record.output ?? 0);
    if (record.unit === "tokens") tokens += quantity;
    else if (record.unit === "images") images += quantity;
    else if (record.unit === "characters") characters += quantity;
    else if (record.unit === "seconds") seconds += quantity;
    if (record.costUsd != null) {
      knownCostUsd += record.costUsd;
    } else if (quantity > 0) {
      unpricedCount += 1;
      unpricedProviders.add(record.provider);
    }
  }
  return {
    tokens,
    images,
    characters,
    seconds,
    knownCostUsd: Math.round(knownCostUsd * 1e6) / 1e6,
    unpricedCount,
    unpricedProviders: [...unpricedProviders],
    recordCount: usage.length,
  };
}

export function sumKnownCost(usage: readonly UsageRecord[]): number | null {
  let total = 0;
  let any = false;
  for (const record of usage) {
    if (record.costUsd != null) {
      total += record.costUsd;
      any = true;
    }
  }
  return any ? Math.round(total * 1e6) / 1e6 : null;
}

/** Combine estimate parts (e.g. current invocation + retry/fallback reserve). Unknown wins. */
export function combineBudgetEstimates(
  ...estimates: Array<CapabilityBudgetEstimate | null | undefined>
): CapabilityBudgetEstimate {
  let costUsd: number | null = 0;
  let tokens = 0;
  let images = 0;
  let characters = 0;
  for (const estimate of estimates) {
    if (!estimate) continue;
    if (estimate.costUsd == null) costUsd = null;
    else if (costUsd != null) costUsd += estimate.costUsd;
    tokens += estimate.tokens ?? 0;
    images += estimate.images ?? 0;
    characters += estimate.characters ?? 0;
  }
  return { costUsd, tokens, images, characters };
}

export function scaleBudgetEstimate(
  estimate: CapabilityBudgetEstimate,
  factor: number,
): CapabilityBudgetEstimate {
  if (factor <= 0) return { costUsd: 0, tokens: 0, images: 0, characters: 0 };
  return {
    costUsd: estimate.costUsd == null ? null : estimate.costUsd * factor,
    tokens: (estimate.tokens ?? 0) * factor,
    images: (estimate.images ?? 0) * factor,
    characters: (estimate.characters ?? 0) * factor,
  };
}

export interface BudgetViolation {
  kind: "cost_unknown" | "cost_limit" | "unit_limit";
  message: string;
  details: Record<string, unknown>;
}

export interface EvaluateBudgetOptions {
  /** Human-readable subject for messages, e.g. `"audio.narration"` or "planning". */
  subject?: string;
}

/**
 * Checks a budget against committed usage and an optional next-invocation
 * estimate. Unknown costs follow the configured policy: a cost cap blocks when
 * any committed usage record is unpriced or the next estimate is unpriced,
 * unless `allowUnknownCosts` is explicitly enabled.
 */
export function evaluateBudget(
  budget: ProductionBudget,
  usage: readonly UsageRecord[],
  estimate?: CapabilityBudgetEstimate | null,
  options: EvaluateBudgetOptions = {},
): BudgetViolation | null {
  const summary = summarizeBudgetUsage(usage);
  const next = estimate ?? null;
  const subject = options.subject ?? "the next invocation";
  const allowUnknown = budget.allowUnknownCosts === true;
  const details = {
    subject,
    limits: {
      maxCostUsd: budget.maxCostUsd ?? null,
      allowUnknownCosts: allowUnknown,
      maxTokens: budget.maxTokens ?? null,
      maxImages: budget.maxImages ?? null,
      maxNarrationCharacters: budget.maxNarrationCharacters ?? null,
    },
    used: {
      costUsd: summary.knownCostUsd,
      unpricedRecords: summary.unpricedCount,
      unpricedProviders: summary.unpricedProviders,
      tokens: summary.tokens,
      images: summary.images,
      characters: summary.characters,
    },
    estimate: next,
  };

  if (budget.maxCostUsd != null) {
    if (summary.unpricedCount > 0 && !allowUnknown) {
      return {
        kind: "cost_unknown",
        message:
          `committed usage already includes ${summary.unpricedCount} provider record(s) with unknown cost` +
          (summary.unpricedProviders.length ? ` (${summary.unpricedProviders.join(", ")})` : "") +
          `. A cost cap (maxCostUsd=${budget.maxCostUsd}) cannot be verified against unknown provider pricing; ` +
          "configure pricing in the API Hub or explicitly allow unknown costs.",
        details,
      };
    }
    if (next && next.costUsd == null && !allowUnknown) {
      return {
        kind: "cost_unknown",
        message:
          `the cost of ${subject} cannot be verified because provider pricing is unknown (no configured price covers this invocation). ` +
          "The run stopped before calling the provider so the cost limit cannot be exceeded. Configure pricing in the API Hub or explicitly allow unknown costs.",
        details,
      };
    }
    const knownAfter = summary.knownCostUsd + (next?.costUsd ?? 0);
    if (knownAfter > budget.maxCostUsd + 1e-9) {
      return {
        kind: "cost_limit",
        message:
          `spending ${(next?.costUsd ?? 0).toFixed(6)} USD on ${subject} would exceed maxCostUsd=${budget.maxCostUsd} ` +
          `(already committed known cost ${summary.knownCostUsd.toFixed(6)} USD).`,
        details,
      };
    }
  }
  if (budget.maxTokens != null && summary.tokens + (next?.tokens ?? 0) > budget.maxTokens) {
    return {
      kind: "unit_limit",
      message: `${subject} needs ${next?.tokens ?? 0} token(s); ${summary.tokens} already committed, maxTokens=${budget.maxTokens}.`,
      details,
    };
  }
  if (budget.maxImages != null && summary.images + (next?.images ?? 0) > budget.maxImages) {
    return {
      kind: "unit_limit",
      message: `${subject} needs ${next?.images ?? 0} image(s); ${summary.images} already committed, maxImages=${budget.maxImages}.`,
      details,
    };
  }
  if (
    budget.maxNarrationCharacters != null &&
    summary.characters + (next?.characters ?? 0) > budget.maxNarrationCharacters
  ) {
    return {
      kind: "unit_limit",
      message: `${subject} needs ${next?.characters ?? 0} narration character(s); ${summary.characters} already committed, maxNarrationCharacters=${budget.maxNarrationCharacters}.`,
      details,
    };
  }
  return null;
}
