import type { Easing } from "./schema";

const c1 = 1.70158;
const c3 = c1 + 1;

export const EASING_FUNCTIONS: Record<Easing, (t: number) => number> = {
  linear: (t) => t,
  easeIn: (t) => t * t * t,
  easeOut: (t) => 1 - (1 - t) ** 3,
  easeInOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  easeOutBack: (t) => 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2,
  easeOutElastic: (t) =>
    t === 0 || t === 1 ? t : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1,
  step: (t) => (t < 1 ? 0 : 1),
};

export function ease(easing: Easing, t: number): number {
  return EASING_FUNCTIONS[easing](clamp01(t));
}

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/**
 * Maps `input` from [inStart, inEnd] to [outStart, outEnd] with easing,
 * clamped at both ends.
 */
export function interpolate(
  input: number,
  [inStart, inEnd]: readonly [number, number],
  [outStart, outEnd]: readonly [number, number],
  easing: Easing = "linear",
): number {
  if (inEnd === inStart) return input >= inEnd ? outEnd : outStart;
  const t = ease(easing, (input - inStart) / (inEnd - inStart));
  return outStart + (outEnd - outStart) * t;
}
