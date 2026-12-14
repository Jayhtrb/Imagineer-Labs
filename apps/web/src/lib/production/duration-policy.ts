/**
 * Duration compliance policy (pure, unit-testable).
 *
 * Target duration = the brief's requested duration. Tolerance is configurable
 * per production (`brief.durationToleranceSeconds`) or per worker environment:
 *   PRODUCTION_DURATION_TOLERANCE_SECONDS  exact tolerance in seconds
 *   PRODUCTION_DURATION_TOLERANCE_PERCENT  percentage of target (default 10%)
 * The default (no override) is max(2 seconds, 10% of target).
 */

export interface DurationPolicyInput {
  durationSeconds: number;
  durationToleranceSeconds?: number | null;
}

export interface DurationPolicy {
  targetSeconds: number;
  toleranceSeconds: number;
  source: "brief" | "env_seconds" | "env_percent" | "default";
}

export interface DurationEvaluation {
  targetSeconds: number;
  toleranceSeconds: number;
  actualSeconds: number;
  /** actual - target (positive = too long). */
  deviationSeconds: number;
  withinTolerance: boolean;
  accepted: boolean;
}

export function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function resolveDurationPolicy(
  input: DurationPolicyInput,
  env: NodeJS.ProcessEnv = process.env,
): DurationPolicy {
  const targetSeconds = Math.max(0, input.durationSeconds);
  if (
    input.durationToleranceSeconds != null &&
    Number.isFinite(input.durationToleranceSeconds) &&
    input.durationToleranceSeconds >= 0
  ) {
    return {
      targetSeconds,
      toleranceSeconds: roundSeconds(input.durationToleranceSeconds),
      source: "brief",
    };
  }
  const secondsRaw = env.PRODUCTION_DURATION_TOLERANCE_SECONDS?.trim();
  if (secondsRaw) {
    const seconds = Number(secondsRaw);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return { targetSeconds, toleranceSeconds: roundSeconds(seconds), source: "env_seconds" };
    }
  }
  const percentRaw = env.PRODUCTION_DURATION_TOLERANCE_PERCENT?.trim();
  if (percentRaw) {
    const percent = Number(percentRaw);
    if (Number.isFinite(percent) && percent >= 0) {
      return {
        targetSeconds,
        toleranceSeconds: roundSeconds((targetSeconds * percent) / 100),
        source: "env_percent",
      };
    }
  }
  return {
    targetSeconds,
    toleranceSeconds: roundSeconds(Math.max(2, targetSeconds * 0.1)),
    source: "default",
  };
}

export function evaluateDuration(
  actualSeconds: number,
  policy: DurationPolicy,
): DurationEvaluation {
  const actual = roundSeconds(Math.max(0, actualSeconds));
  const deviation = roundSeconds(actual - policy.targetSeconds);
  const withinTolerance = Math.abs(deviation) <= policy.toleranceSeconds + 1e-9;
  return {
    targetSeconds: policy.targetSeconds,
    toleranceSeconds: policy.toleranceSeconds,
    actualSeconds: actual,
    deviationSeconds: deviation,
    withinTolerance,
    accepted: withinTolerance,
  };
}

/** Speed multiplier needed to shrink audio from actual to target (bounded 1–4). */
export function correctionSpeedFactor(actualSeconds: number, targetSeconds: number): number {
  if (actualSeconds <= 0 || targetSeconds <= 0) return 1;
  return Math.min(4, Math.max(1, actualSeconds / targetSeconds));
}
