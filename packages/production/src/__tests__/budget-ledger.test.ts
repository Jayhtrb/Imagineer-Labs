import { describe, expect, it } from "vitest";
import {
  combineBudgetEstimates,
  evaluateBudget,
  scaleBudgetEstimate,
  summarizeBudgetUsage,
} from "../budget";
import { productionBudgetSchema, type UsageRecord } from "../schema";

function usage(overrides: Partial<UsageRecord>): UsageRecord {
  return {
    provider: "openai",
    model: "gpt-4.1-mini",
    operation: "planning",
    unit: "tokens",
    input: 100,
    output: 50,
    costUsd: 0.01,
    ...overrides,
  };
}

describe("budget ledger", () => {
  it("sums planning/blueprint/stage usage and accounts for unpriced records", () => {
    const summary = summarizeBudgetUsage([
      usage({ unit: "tokens", input: 100, output: 50, costUsd: 0.01 }),
      usage({
        provider: "elevenlabs",
        model: "v2",
        unit: "characters",
        input: 200,
        output: 0,
        costUsd: null,
      }),
      usage({
        provider: "openai",
        model: "gpt-image-2",
        unit: "images",
        input: 0,
        output: 1,
        costUsd: null,
      }),
      usage({ unit: "characters", input: 30, output: 0, costUsd: 0.002 }),
    ]);
    expect(summary.tokens).toBe(150);
    expect(summary.characters).toBe(230);
    expect(summary.images).toBe(1);
    expect(summary.knownCostUsd).toBeCloseTo(0.012, 6);
    expect(summary.unpricedCount).toBe(2);
    expect(summary.unpricedProviders).toEqual(["elevenlabs", "openai"]);
  });

  it("includes planning usage in token and cost caps", () => {
    const budget = productionBudgetSchema.parse({ maxTokens: 1000, maxCostUsd: 0.02 });
    const planning = [usage({ input: 700, output: 400, costUsd: 0.012 })];
    const violation = evaluateBudget(budget, planning, { costUsd: 0.005, tokens: 300 });
    expect(violation?.kind).toBe("unit_limit");
    expect(violation?.message).toContain("maxTokens=1000");
    const costViolation = evaluateBudget(budget, planning, { costUsd: 0.009, tokens: 0 });
    expect(costViolation?.kind).toBe("cost_limit");
    expect(costViolation?.message).toContain("maxCostUsd=0.02");
    // Already committed planning usage over a cap blocks even a zero-cost next step.
    expect(
      evaluateBudget(productionBudgetSchema.parse({ maxTokens: 500 }), planning, { costUsd: 0 }),
    ).not.toBeNull();
  });

  it("follows the unknown-cost policy for committed and estimated costs", () => {
    const budget = productionBudgetSchema.parse({ maxCostUsd: 1 });
    const committed = [usage({ costUsd: null })];
    const blocked = evaluateBudget(budget, committed, { costUsd: 0.01 });
    expect(blocked?.kind).toBe("cost_unknown");
    expect(blocked?.message).toContain("committed usage already includes");
    expect(
      evaluateBudget(
        productionBudgetSchema.parse({ maxCostUsd: 1, allowUnknownCosts: true }),
        committed,
        { costUsd: 0.01 },
      ),
    ).toBeNull();
    const estimateUnknown = evaluateBudget(budget, [usage({ costUsd: 0.01 })], {
      costUsd: null,
    });
    expect(estimateUnknown?.kind).toBe("cost_unknown");
    expect(
      evaluateBudget(
        productionBudgetSchema.parse({ maxCostUsd: 1, allowUnknownCosts: true }),
        [usage({ costUsd: 0.01 })],
        { costUsd: null },
      ),
    ).toBeNull();
    // Known committed cost still counts even when unknown costs are allowed.
    expect(
      evaluateBudget(
        productionBudgetSchema.parse({ maxCostUsd: 0.01, allowUnknownCosts: true }),
        [usage({ costUsd: 0.02 })],
        { costUsd: 0 },
      )?.kind,
    ).toBe("cost_limit");
  });

  it("combines and scales fallback/retry estimates with unknown winning", () => {
    const combined = combineBudgetEstimates(
      { costUsd: 0.01, tokens: 100, characters: 20 },
      { costUsd: 0.02, tokens: 50 },
      { costUsd: null, images: 1 },
    );
    expect(combined).toEqual({ costUsd: null, tokens: 150, images: 1, characters: 20 });
    expect(scaleBudgetEstimate({ costUsd: 0.01, tokens: 100, images: 1 }, 2)).toEqual({
      costUsd: 0.02,
      tokens: 200,
      images: 2,
      characters: 0,
    });
    expect(scaleBudgetEstimate({ costUsd: null, tokens: 10 }, 3).costUsd).toBeNull();
  });
});
