import type { ShapeLayer } from "@imagineer/video-core";

/** Approximate outline length, used to animate stroke drawing without `pathLength`. */
export function shapePerimeter(shape: ShapeLayer, width: number, height: number): number {
  switch (shape.shape) {
    case "rect":
      return 2 * (width + height);
    case "ellipse": {
      const a = width / 2;
      const b = height / 2;
      return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
    }
    case "line":
      return Math.hypot(width, height);
    case "polygon": {
      const pts = (shape.points ?? []).map(([x, y]) => [x * width, y * height] as const);
      let length = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x1, y1] = pts[i]!;
        const [x2, y2] = pts[(i + 1) % pts.length]!;
        length += Math.hypot(x2 - x1, y2 - y1);
      }
      return length;
    }
  }
}

/** Makes an arbitrary string safe for use in an SVG id / url(#…) reference. */
export function svgId(...parts: string[]): string {
  return parts.join("-").replace(/[^A-Za-z0-9_-]/g, "_");
}

export function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
