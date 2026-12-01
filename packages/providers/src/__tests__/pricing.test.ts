import { describe, expect, it } from "vitest";
import { budgetStatus, estimateCostUsd, findPrice } from "../pricing";

describe("pricing", () => {
  const rules = [
    { modelPattern: "model-x*", inputPerMillionUsd: 1, outputPerMillionUsd: 2 },
    { modelPattern: "model-x-mini*", inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.2 },
    { modelPattern: "model-x-mini-2024", inputPerMillionUsd: 0.05, outputPerMillionUsd: 0.1 },
  ];

  it("prefers exact matches, then the longest prefix", () => {
    expect(findPrice("model-x-mini-2024", rules)?.inputPerMillionUsd).toBe(0.05);
    expect(findPrice("model-x-mini-2025", rules)?.inputPerMillionUsd).toBe(0.1);
    expect(findPrice("model-x-large", rules)?.inputPerMillionUsd).toBe(1);
    expect(findPrice("other", rules)).toBeNull();
  });

  it("estimates cost in USD per million tokens", () => {
    expect(
      estimateCostUsd(
        { inputTokens: 1_000_000, outputTokens: 500_000 },
        { inputPerMillionUsd: 3, outputPerMillionUsd: 15 },
      ),
    ).toBe(10.5);
    expect(estimateCostUsd({ inputTokens: 1, outputTokens: 1 }, null)).toBeNull();
    expect(
      estimateCostUsd(
        { inputTokens: 7, outputTokens: 0 },
        { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0 },
      ),
    ).toBe(0.000001);
  });

  it("classifies budget usage", () => {
    expect(budgetStatus(5, null).level).toBe("none");
    expect(budgetStatus(5, 100).level).toBe("ok");
    expect(budgetStatus(85, 100).level).toBe("warning");
    expect(budgetStatus(100, 100).level).toBe("exceeded");
    expect(budgetStatus(60, 100, 50).level).toBe("warning");
  });
});
