import type { Fill } from "./schema";

export function isSolidFill(fill: Fill): fill is string {
  return typeof fill === "string";
}

/** Linear gradient endpoints (0–1 box units) for an angle in degrees; 90 = left → right. */
export function linearGradientVector(angle: number) {
  const rad = ((angle - 90) * Math.PI) / 180;
  const dx = Math.cos(rad) / 2;
  const dy = Math.sin(rad) / 2;
  return { x1: 0.5 - dx, y1: 0.5 - dy, x2: 0.5 + dx, y2: 0.5 + dy };
}
