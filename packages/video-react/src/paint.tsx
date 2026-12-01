/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { linearGradientVector, type Fill } from "@imagineer/video-core";
import type { ReactElement } from "react";

export interface Paint {
  /** Value for `fill` / `stroke`. */
  value: string;
  /** Gradient definition to place in <defs>, if any. */
  def: ReactElement | null;
}

/** Turns a schema fill into an SVG paint, creating a gradient def when needed. */
export function toPaint(fill: Fill, id: string): Paint {
  if (typeof fill === "string") return { value: fill === "transparent" ? "none" : fill, def: null };
  const stops = fill.stops.map((stop, i) => (
    <stop key={i} offset={stop.offset} stopColor={stop.color} />
  ));
  if (fill.type === "linear") {
    const v = linearGradientVector(fill.angle);
    return {
      value: `url(#${id})`,
      def: (
        <linearGradient id={id} x1={v.x1} y1={v.y1} x2={v.x2} y2={v.y2}>
          {stops}
        </linearGradient>
      ),
    };
  }
  return {
    value: `url(#${id})`,
    def: (
      <radialGradient id={id} cx={fill.cx} cy={fill.cy} r={fill.r}>
        {stops}
      </radialGradient>
    ),
  };
}
