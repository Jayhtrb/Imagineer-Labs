/** @jsxRuntime automatic */
/** @jsxImportSource react */
import {
  evaluateLayer,
  getDrawProgress,
  getVisibleCharacters,
  type Asset,
  type ImageLayer,
  type Layer,
  type LayerState,
  type ShapeLayer,
  type TextLayer,
} from "@imagineer/video-core";
import type { ReactElement } from "react";
import { round, shapePerimeter, svgId } from "./geometry";
import { toPaint } from "./paint";

export const FONT_STACK = "Inter, 'Inter Variable', ui-sans-serif, system-ui, sans-serif";

interface LayerProps<T extends Layer> {
  layer: T;
  state: LayerState;
  idBase: string;
}

/** Transform: move to (x, y), rotate/scale around that point. */
function transformFor(state: LayerState): string {
  const sx = round(state.scale * state.scaleX);
  const sy = round(state.scale * state.scaleY);
  return `translate(${round(state.x)} ${round(state.y)}) rotate(${round(state.rotation)}) scale(${sx} ${sy})`;
}

function TextLayerView({ layer, state, idBase }: LayerProps<TextLayer>) {
  const paint = toPaint(layer.fill, svgId(idBase, "fill"));
  const visible = getVisibleCharacters(layer.text, state.localFrame, layer.typewriterFrames);
  const text = Array.from(layer.text).slice(0, visible).join("");
  const lines = text.split("\n");
  const lineHeight = layer.fontSize * layer.lineHeight;
  const blockHeight = layer.text.split("\n").length * lineHeight;
  const top = -layer.anchorY * blockHeight;
  const shadowId = svgId(idBase, "shadow");

  return (
    <>
      {(paint.def || layer.shadow) && (
        <defs>
          {paint.def}
          {layer.shadow && (
            <filter id={shadowId} x="-20%" y="-50%" width="140%" height="200%">
              <feDropShadow
                dx={0}
                dy={layer.shadow.offsetY}
                stdDeviation={layer.shadow.blur / 2}
                floodColor={layer.shadow.color}
              />
            </filter>
          )}
        </defs>
      )}
      <text
        textAnchor={layer.align}
        fontFamily={
          layer.fontFamily === "Inter" ? FONT_STACK : `${layer.fontFamily}, ${FONT_STACK}`
        }
        fontSize={layer.fontSize}
        fontWeight={layer.fontWeight}
        letterSpacing={layer.letterSpacing || undefined}
        fill={paint.value}
        xmlSpace="preserve"
        filter={layer.shadow ? `url(#${shadowId})` : undefined}
      >
        {lines.map((line, i) => (
          // Baseline ≈ line centre + 0.35em (Inter metrics), identical in preview and render.
          <tspan key={i} x={0} y={round(top + (i + 0.5) * lineHeight + layer.fontSize * 0.35)}>
            {line || " "}
          </tspan>
        ))}
      </text>
    </>
  );
}

function ShapeLayerView({ layer, state, idBase }: LayerProps<ShapeLayer>) {
  const width = Math.max(0, state.width ?? layer.width);
  const height = Math.max(0, state.height ?? layer.height);
  const paint = toPaint(layer.fill, svgId(idBase, "fill"));
  const left = -layer.anchorX * width;
  const top = -layer.anchorY * height;

  const strokeProps: Record<string, string | number | undefined> = {
    stroke: layer.stroke,
    strokeWidth: layer.stroke ? layer.strokeWidth : undefined,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  };
  if (layer.drawFrames && layer.stroke) {
    const length = round(shapePerimeter(layer, width, height));
    const progress = getDrawProgress(state.localFrame, layer.drawFrames);
    strokeProps.strokeDasharray = `${length} ${length}`;
    strokeProps.strokeDashoffset = round(length * (1 - progress));
  }

  let element: ReactElement;
  switch (layer.shape) {
    case "rect": {
      const r = Math.min(layer.cornerRadius, width / 2, height / 2);
      element = (
        <rect
          x={round(left)}
          y={round(top)}
          width={round(width)}
          height={round(height)}
          rx={round(r)}
          fill={paint.value}
          {...strokeProps}
        />
      );
      break;
    }
    case "ellipse":
      element = (
        <ellipse
          cx={round(left + width / 2)}
          cy={round(top + height / 2)}
          rx={round(width / 2)}
          ry={round(height / 2)}
          fill={paint.value}
          {...strokeProps}
        />
      );
      break;
    case "line":
      element = (
        <line
          x1={round(left)}
          y1={round(top)}
          x2={round(left + width)}
          y2={round(top + height)}
          {...strokeProps}
        />
      );
      break;
    case "polygon":
      element = (
        <polygon
          points={(layer.points ?? [])
            .map(([px, py]) => `${round(left + px * width)},${round(top + py * height)}`)
            .join(" ")}
          fill={paint.value}
          {...strokeProps}
        />
      );
      break;
  }

  return (
    <>
      {paint.def && <defs>{paint.def}</defs>}
      {element}
    </>
  );
}

function ImageLayerView({
  layer,
  state,
  idBase,
  asset,
}: LayerProps<ImageLayer> & { asset: Asset | undefined }) {
  if (!asset || asset.kind !== "image") return null;
  const width = Math.max(0, state.width ?? layer.width);
  const height = Math.max(0, state.height ?? layer.height);
  const left = round(-layer.anchorX * width);
  const top = round(-layer.anchorY * height);
  const clipId = svgId(idBase, "clip");
  const aspect =
    layer.fit === "cover" ? "xMidYMid slice" : layer.fit === "contain" ? "xMidYMid meet" : "none";

  return (
    <>
      <defs>
        <clipPath id={clipId}>
          <rect
            x={left}
            y={top}
            width={round(width)}
            height={round(height)}
            rx={round(layer.cornerRadius)}
          />
        </clipPath>
      </defs>
      <image
        href={asset.src}
        x={left}
        y={top}
        width={round(width)}
        height={round(height)}
        preserveAspectRatio={aspect}
        clipPath={`url(#${clipId})`}
      />
    </>
  );
}

/** Draws one layer at a scene-local frame, or nothing when it is off screen. */
export function LayerView({
  layer,
  sceneFrame,
  sceneDuration,
  assets,
  idPrefix,
}: {
  layer: Layer;
  sceneFrame: number;
  sceneDuration: number;
  assets: Record<string, Asset>;
  idPrefix: string;
}) {
  const state = evaluateLayer(layer, sceneFrame, sceneDuration);
  if (!state || state.opacity <= 0) return null;
  const idBase = svgId(idPrefix, layer.id);
  const blurId = svgId(idBase, "blur");

  return (
    <g
      transform={transformFor(state)}
      opacity={state.opacity < 1 ? round(state.opacity) : undefined}
      filter={state.blur > 0.05 ? `url(#${blurId})` : undefined}
      data-layer={layer.id}
    >
      {state.blur > 0.05 && (
        <defs>
          <filter id={blurId} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation={round(state.blur)} />
          </filter>
        </defs>
      )}
      {layer.type === "text" && <TextLayerView layer={layer} state={state} idBase={idBase} />}
      {layer.type === "shape" && <ShapeLayerView layer={layer} state={state} idBase={idBase} />}
      {layer.type === "image" && (
        <ImageLayerView layer={layer} state={state} idBase={idBase} asset={assets[layer.assetId]} />
      )}
    </g>
  );
}
