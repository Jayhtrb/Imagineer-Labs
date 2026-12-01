import type { Composition, Layer, Scene } from "./schema";

/**
 * Structural transforms used by editors: change frame rate (keeping real
 * timing) or canvas size (keeping the design). Both return new objects and
 * should be re-validated with `parseComposition` before saving.
 */

const SIZE_PROPS = new Set(["width", "height", "blur"]);

/** Converts every frame value so the composition keeps its timing at a new fps. */
export function retimeComposition(c: Composition, fps: number): Composition {
  if (fps === c.fps) return c;
  const r = fps / c.fps;
  const f = (frames: number) => Math.round(frames * r);
  const fPos = (frames: number) => Math.max(1, f(frames));

  const retimeLayer = (layer: Layer): Layer => {
    const base = {
      ...layer,
      from: f(layer.from),
      durationInFrames:
        layer.durationInFrames === undefined ? undefined : fPos(layer.durationInFrames),
      enter: layer.enter && {
        ...layer.enter,
        durationInFrames: fPos(layer.enter.durationInFrames),
      },
      exit: layer.exit && { ...layer.exit, durationInFrames: fPos(layer.exit.durationInFrames) },
      animations: layer.animations.map((a) => ({
        ...a,
        keyframes: a.keyframes.map((k) => ({ ...k, frame: f(k.frame) })),
      })),
    };
    if (layer.type === "text") {
      return {
        ...base,
        type: "text",
        typewriterFrames:
          layer.typewriterFrames === undefined ? undefined : f(layer.typewriterFrames),
      } as Layer;
    }
    if (layer.type === "shape") {
      return {
        ...base,
        type: "shape",
        drawFrames: layer.drawFrames === undefined ? undefined : f(layer.drawFrames),
      } as Layer;
    }
    return base as Layer;
  };

  const scenes: Scene[] = c.scenes.map((scene) => ({
    ...scene,
    durationInFrames: fPos(scene.durationInFrames),
    transitionIn: scene.transitionIn && {
      ...scene.transitionIn,
      durationInFrames: fPos(scene.transitionIn.durationInFrames),
    },
    layers: scene.layers.map(retimeLayer),
  }));
  // Rounding can make a transition exceed a neighbour; clamp to stay valid.
  scenes.forEach((scene, i) => {
    const prev = scenes[i - 1];
    if (scene.transitionIn && prev) {
      scene.transitionIn.durationInFrames = Math.min(
        scene.transitionIn.durationInFrames,
        prev.durationInFrames,
        scene.durationInFrames,
      );
    }
  });

  return {
    ...c,
    fps,
    scenes,
    audio: c.audio.map((t) => ({
      ...t,
      startFrame: f(t.startFrame),
      durationInFrames: t.durationInFrames === undefined ? undefined : fPos(t.durationInFrames),
      fadeInFrames: f(t.fadeInFrames),
      fadeOutFrames: f(t.fadeOutFrames),
    })),
    subtitles: c.subtitles.map((s) => ({
      ...s,
      startFrame: f(s.startFrame),
      endFrame: Math.max(f(s.startFrame) + 1, f(s.endFrame)),
    })),
  };
}

/** Scales the design uniformly onto a new canvas and centres it. */
export function resizeComposition(c: Composition, width: number, height: number): Composition {
  if (width === c.width && height === c.height) return c;
  const s = Math.min(width / c.width, height / c.height);
  const ox = (width - c.width * s) / 2;
  const oy = (height - c.height * s) / 2;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const X = (v: number) => r2(ox + v * s);
  const Y = (v: number) => r2(oy + v * s);
  const S = (v: number) => r2(v * s);

  const resizeLayer = (layer: Layer): Layer => {
    const base = {
      ...layer,
      x: X(layer.x),
      y: Y(layer.y),
      blur: S(layer.blur),
      enter: layer.enter && { ...layer.enter, distance: S(layer.enter.distance) },
      exit: layer.exit && { ...layer.exit, distance: S(layer.exit.distance) },
      animations: layer.animations.map((a) => ({
        ...a,
        keyframes: a.keyframes.map((k) => ({
          ...k,
          value:
            a.property === "x"
              ? X(k.value)
              : a.property === "y"
                ? Y(k.value)
                : SIZE_PROPS.has(a.property)
                  ? S(k.value)
                  : k.value,
        })),
      })),
    };
    switch (layer.type) {
      case "text":
        return {
          ...base,
          type: "text",
          fontSize: Math.max(1, S(layer.fontSize)),
          letterSpacing: S(layer.letterSpacing),
          shadow: layer.shadow && {
            ...layer.shadow,
            blur: S(layer.shadow.blur),
            offsetY: S(layer.shadow.offsetY),
          },
        } as Layer;
      case "shape":
        return {
          ...base,
          type: "shape",
          width: S(layer.width),
          height: S(layer.height),
          strokeWidth: S(layer.strokeWidth),
          cornerRadius: S(layer.cornerRadius),
        } as Layer;
      case "image":
        return {
          ...base,
          type: "image",
          width: Math.max(1, S(layer.width)),
          height: Math.max(1, S(layer.height)),
          cornerRadius: S(layer.cornerRadius),
        } as Layer;
    }
  };

  return {
    ...c,
    width,
    height,
    scenes: c.scenes.map((scene) => ({ ...scene, layers: scene.layers.map(resizeLayer) })),
    subtitleStyle: {
      ...c.subtitleStyle,
      fontSize: Math.max(8, S(c.subtitleStyle.fontSize)),
      marginBottom: S(c.subtitleStyle.marginBottom),
    },
  };
}

/** Sets each scene's duration (seconds), keeping transitions within bounds. */
export function setSceneDurations(
  c: Composition,
  secondsBySceneId: Record<string, number>,
): Composition {
  const scenes = c.scenes.map((scene) => {
    const seconds = secondsBySceneId[scene.id];
    return seconds === undefined
      ? scene
      : { ...scene, durationInFrames: Math.max(1, Math.round(seconds * c.fps)) };
  });
  scenes.forEach((scene, i) => {
    const prev = scenes[i - 1];
    if (scene.transitionIn && prev) {
      scenes[i] = {
        ...scene,
        transitionIn: {
          ...scene.transitionIn,
          durationInFrames: Math.min(
            scene.transitionIn.durationInFrames,
            prev.durationInFrames,
            scene.durationInFrames,
          ),
        },
      };
    }
  });
  return { ...c, scenes };
}
