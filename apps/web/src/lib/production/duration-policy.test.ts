import { describe, expect, it } from "vitest";
import { correctionSpeedFactor, evaluateDuration, resolveDurationPolicy } from "./duration-policy";

describe("duration compliance policy", () => {
  it("defaults tolerance to max(2s, 10% of target)", () => {
    expect(
      resolveDurationPolicy({ durationSeconds: 45 }, {} as unknown as NodeJS.ProcessEnv),
    ).toEqual({
      targetSeconds: 45,
      toleranceSeconds: 4.5,
      source: "default",
    });
    expect(
      resolveDurationPolicy({ durationSeconds: 10 }, {} as unknown as NodeJS.ProcessEnv),
    ).toEqual({
      targetSeconds: 10,
      toleranceSeconds: 2,
      source: "default",
    });
  });

  it("supports per-production brief tolerance and environment overrides", () => {
    expect(
      resolveDurationPolicy(
        { durationSeconds: 30, durationToleranceSeconds: 1.5 },
        {} as unknown as NodeJS.ProcessEnv,
      ),
    ).toEqual({ targetSeconds: 30, toleranceSeconds: 1.5, source: "brief" });
    expect(
      resolveDurationPolicy({ durationSeconds: 30 }, {
        PRODUCTION_DURATION_TOLERANCE_SECONDS: "3",
      } as unknown as NodeJS.ProcessEnv),
    ).toEqual({ targetSeconds: 30, toleranceSeconds: 3, source: "env_seconds" });
    expect(
      resolveDurationPolicy({ durationSeconds: 30 }, {
        PRODUCTION_DURATION_TOLERANCE_PERCENT: "20",
      } as unknown as NodeJS.ProcessEnv),
    ).toEqual({ targetSeconds: 30, toleranceSeconds: 6, source: "env_percent" });
    // Brief wins over env; invalid env falls through to defaults.
    expect(
      resolveDurationPolicy({ durationSeconds: 30, durationToleranceSeconds: 2 }, {
        PRODUCTION_DURATION_TOLERANCE_SECONDS: "9",
      } as unknown as NodeJS.ProcessEnv).source,
    ).toBe("brief");
    expect(
      resolveDurationPolicy({ durationSeconds: 30 }, {
        PRODUCTION_DURATION_TOLERANCE_SECONDS: "nope",
      } as unknown as NodeJS.ProcessEnv).source,
    ).toBe("default");
  });

  it("evaluates drift and records the accepted deviation", () => {
    const policy = resolveDurationPolicy(
      { durationSeconds: 30, durationToleranceSeconds: 2 },
      {} as NodeJS.ProcessEnv,
    );
    const accepted = evaluateDuration(31.5, policy);
    expect(accepted).toMatchObject({
      targetSeconds: 30,
      toleranceSeconds: 2,
      actualSeconds: 31.5,
      deviationSeconds: 1.5,
      withinTolerance: true,
      accepted: true,
    });
    const rejected = evaluateDuration(33.1, policy);
    expect(rejected.withinTolerance).toBe(false);
    expect(rejected.accepted).toBe(false);
    expect(rejected.deviationSeconds).toBeCloseTo(3.1, 5);
  });

  it("computes a bounded speed correction factor for overlong compositions", () => {
    expect(correctionSpeedFactor(33, 30)).toBeCloseTo(1.1, 5);
    expect(correctionSpeedFactor(200, 30)).toBe(4);
    expect(correctionSpeedFactor(20, 30)).toBe(1);
    expect(correctionSpeedFactor(0, 30)).toBe(1);
  });
});
