/** @jsxRuntime automatic */
/** @jsxImportSource react */
import {
  getTransitionStyle,
  resolveFrame,
  type Composition,
  type ResolvedScene,
} from "@imagineer/video-core";
import type { SVGProps } from "react";
import { round, svgId } from "./geometry";
import { FONT_STACK, LayerView } from "./layers";
import { toPaint } from "./paint";

export interface CompositionFrameProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  composition: Composition;
  frame: number;
  /** Prefix for SVG ids, so several frames can share one document. */
  idPrefix?: string;
}

function SceneView({
  resolved,
  composition,
  idPrefix,
}: {
  resolved: ResolvedScene;
  composition: Composition;
  idPrefix: string;
}) {
  const { scene, localFrame, transition } = resolved;
  const { width, height } = composition;
  const style = getTransitionStyle(transition, width, height);
  const sceneId = svgId(idPrefix, "scene", scene.id);
  const background = scene.background ? toPaint(scene.background, svgId(sceneId, "bg")) : null;
  const clipId = svgId(sceneId, "clip");
  const cx = width / 2;
  const cy = height / 2;
  const transform =
    style.translateX || style.translateY || style.scale !== 1
      ? `translate(${round(style.translateX + cx)} ${round(style.translateY + cy)}) scale(${round(style.scale)}) translate(${-cx} ${-cy})`
      : undefined;

  return (
    <g
      transform={transform}
      opacity={style.opacity < 1 ? round(style.opacity) : undefined}
      clipPath={style.clip ? `url(#${clipId})` : undefined}
      data-scene={scene.id}
    >
      {(background?.def || style.clip) && (
        <defs>
          {background?.def}
          {style.clip && (
            <clipPath id={clipId}>
              <rect
                x={round(style.clip.x)}
                y={round(style.clip.y)}
                width={round(style.clip.width)}
                height={round(style.clip.height)}
              />
            </clipPath>
          )}
        </defs>
      )}
      {background && <rect width={width} height={height} fill={background.value} />}
      {scene.layers.map((layer) => (
        <LayerView
          key={layer.id}
          layer={layer}
          sceneFrame={localFrame}
          sceneDuration={scene.durationInFrames}
          assets={composition.assets}
          idPrefix={sceneId}
        />
      ))}
    </g>
  );
}

function SubtitleView({ composition, text }: { composition: Composition; text: string }) {
  const style = composition.subtitleStyle;
  const lines = text.split("\n");
  const lineHeight = style.fontSize * 1.3;
  const bottom = composition.height - style.marginBottom;
  return (
    <text
      textAnchor="middle"
      fontFamily={FONT_STACK}
      fontSize={style.fontSize}
      fontWeight={600}
      fill={style.color}
      stroke={style.background}
      strokeWidth={round(style.fontSize * 0.3)}
      strokeLinejoin="round"
      paintOrder="stroke"
      data-subtitle=""
    >
      {lines.map((line, i) => (
        <tspan
          key={i}
          x={composition.width / 2}
          y={round(bottom - (lines.length - 1 - i) * lineHeight)}
        >
          {line}
        </tspan>
      ))}
    </text>
  );
}

/**
 * One frame of a composition as a standalone SVG. Used by the browser Player
 * and rendered to static markup on the server for MP4 encoding.
 */
export function CompositionFrame({
  composition,
  frame,
  idPrefix = "c",
  ...svgProps
}: CompositionFrameProps) {
  const resolved = resolveFrame(composition, frame);
  const background = toPaint(composition.background, svgId(idPrefix, "bg"));

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={composition.width}
      height={composition.height}
      viewBox={`0 0 ${composition.width} ${composition.height}`}
      {...svgProps}
    >
      {background.def && <defs>{background.def}</defs>}
      <rect width={composition.width} height={composition.height} fill={background.value} />
      {resolved.scenes.map((scene) => (
        <SceneView
          key={scene.scene.id}
          resolved={scene}
          composition={composition}
          idPrefix={idPrefix}
        />
      ))}
      {resolved.subtitle && composition.subtitleStyle.burnIn && (
        <SubtitleView composition={composition} text={resolved.subtitle.text} />
      )}
    </svg>
  );
}
