import { describe, expect, it } from "vitest";
import { estimateTokenCostUsd, summarizeUsage } from "../cost";
import type { UsageRecord } from "../schema";

const llm: UsageRecord = {
  provider: "openai",
  model: "gpt-4o-mini",
  operation: "text.generate",
  unit: "tokens",
  input: 1000,
  output: 500,
  costUsd: null,
};

describe("cost helpers", () => {
  it("estimates token cost only when a price is known", () => {
    expect(estimateTokenCostUsd({ input: 1000, output: 500 }, null)).toBeNull();
    expect(
      estimateTokenCostUsd(
        { input: 1000, output: 500 },
        { inputPerMillionUsd: 1.5, outputPerMillionUsd: 2 },
      ),
    ).toBe(0.0025);
  });

  it("never invents a cost when records are unpriced", () => {
    const summary = summarizeUsage([
      llm,
      {
        provider: "elevenlabs",
        model: "eleven_multilingual_v2",
        operation: "audio.narration",
        unit: "characters",
        input: 420,
        output: 0,
        costUsd: null,
      },
    ]);
    expect(summary.costUsd).toBeNull();
    expect(summary.unpriced).toBe(2);
    expect(summary.tokensIn).toBe(1000);
    expect(summary.tokensOut).toBe(500);
    expect(summary.characters).toBe(420);
    expect(summary.providers).toEqual(["openai", "elevenlabs"]);
  });

  it("sums known costs and counts unknown ones separately", () => {
    const summary = summarizeUsage([
      { ...llm, costUsd: 0.0025 },
      {
        provider: "openai",
        model: "gpt-image-1",
        operation: "image.generate",
        unit: "images",
        input: 0,
        output: 3,
        costUsd: null,
      },
      {
        provider: "openai",
        model: "gpt-4o",
        operation: "text.generate",
        unit: "tokens",
        input: 200,
        output: 100,
        costUsd: 0.001,
      },
    ]);
    expect(summary.items).toBe(3);
    expect(summary.costUsd).toBeCloseTo(0.0035);
    expect(summary.unpriced).toBe(1);
    expect(summary.images).toBe(3);
    expect(summary.tokensIn).toBe(1200);
    expect(summary.tokensOut).toBe(600);
    expect(summary.models).toEqual(["gpt-4o-mini", "gpt-image-1", "gpt-4o"]);
  });
});
