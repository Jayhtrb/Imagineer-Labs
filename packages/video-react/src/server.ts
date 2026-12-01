import type { Composition } from "@imagineer/video-core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompositionFrame } from "./composition";

/** Renders one frame to an SVG document string (no React runtime needed to display it). */
export function renderFrameToSvg(composition: Composition, frame: number): string {
  return renderToStaticMarkup(createElement(CompositionFrame, { composition, frame }));
}
