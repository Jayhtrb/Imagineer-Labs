import { clamp01, ease, interpolate } from "./easing";
import type {
  AnimatableProperty,
  AudioTrack,
  Composition,
  Layer,
  Scene,
  SubtitleCue,
  Transition,
} from "./schema";
import { getCompositionDurationUnchecked } from "./schema";

/** Total frames, accounting for transition overlaps. */
export function getCompositionDuration(c: Pick<Composition, "scenes">): number {
  return getCompositionDurationUnchecked(c);
}

export function framesToSeconds(frames: number, fps: number): number {
  return frames / fps;
}

export interface SceneSpan {
  scene: Scene;
  index: number;
  /** Global frame where the scene starts (inclusive). */
  start: number;
  /** Global frame where the scene ends (exclusive). */
  end: number;
}

/** Global start/end frame of every scene. */
export function getSceneSpans(c: Pick<Composition, "scenes">): SceneSpan[] {
  const spans: SceneSpan[] = [];
  let cursor = 0;
  c.scenes.forEach((scene, index) => {
    const overlap = index > 0 ? (scene.transitionIn?.durationInFrames ?? 0) : 0;
    const start = cursor - overlap;
    spans.push({ scene, index, start, end: start + scene.durationInFrames });
    cursor = start + scene.durationInFrames;
  });
  return spans;
}

export interface ActiveTransition {
  transition: Transition;
  /** Eased progress 0 → 1 of the incoming scene. */
  progress: number;
  role: "in" | "out";
}

export interface ResolvedScene {
  scene: Scene;
  index: number;
  localFrame: number;
  transition: ActiveTransition | null;
}

export interface ResolvedFrame {
  frame: number;
  /** Back-to-front: during a transition the outgoing scene comes first. */
  scenes: ResolvedScene[];
  subtitle: SubtitleCue | null;
}

/** Everything a renderer needs to draw one frame. Pure and deterministic. */
export function resolveFrame(c: Composition, frame: number): ResolvedFrame {
  const duration = getCompositionDuration(c);
  const f = Math.max(0, Math.min(Math.floor(frame), Math.max(0, duration - 1)));
  const spans = getSceneSpans(c);
  const scenes: ResolvedScene[] = [];

  for (const span of spans) {
    if (f < span.start || f >= span.end) continue;
    const localFrame = f - span.start;
    let transition: ActiveTransition | null = null;

    const incoming = span.index > 0 ? span.scene.transitionIn : undefined;
    if (incoming && localFrame < incoming.durationInFrames) {
      transition = {
        transition: incoming,
        progress: ease(incoming.easing, (localFrame + 1) / incoming.durationInFrames),
        role: "in",
      };
    }

    const next = spans[span.index + 1];
    const outgoing = next?.scene.transitionIn;
    if (next && outgoing && f >= next.start) {
      transition = {
        transition: outgoing,
        progress: ease(outgoing.easing, (f - next.start + 1) / outgoing.durationInFrames),
        role: "out",
      };
    }

    scenes.push({ scene: span.scene, index: span.index, localFrame, transition });
  }

  return { frame: f, scenes, subtitle: getActiveSubtitle(c.subtitles, f) };
}

export interface TransitionStyle {
  opacity: number;
  translateX: number;
  translateY: number;
  scale: number;
  /** Visible rectangle, for wipes. */
  clip: { x: number; y: number; width: number; height: number } | null;
}

const IDENTITY: TransitionStyle = {
  opacity: 1,
  translateX: 0,
  translateY: 0,
  scale: 1,
  clip: null,
};

/** Visual effect of a transition on a scene, for a canvas of the given size. */
export function getTransitionStyle(
  active: ActiveTransition | null,
  width: number,
  height: number,
): TransitionStyle {
  if (!active) return IDENTITY;
  const { transition, progress: p, role } = active;
  const dir = transition.direction;
  const dx = dir === "left" ? -1 : dir === "right" ? 1 : 0;
  const dy = dir === "up" ? -1 : dir === "down" ? 1 : 0;

  switch (transition.type) {
    case "fade":
      // Incoming scene fades in over the outgoing one.
      return role === "in" ? { ...IDENTITY, opacity: p } : IDENTITY;
    case "slide":
      // Push: incoming enters from the opposite side of `direction`, outgoing leaves towards it.
      return role === "in"
        ? { ...IDENTITY, translateX: -dx * width * (1 - p), translateY: -dy * height * (1 - p) }
        : { ...IDENTITY, translateX: dx * width * p, translateY: dy * height * p };
    case "wipe": {
      if (role === "out") return IDENTITY;
      const w = dx !== 0 ? width * p : width;
      const h = dy !== 0 ? height * p : height;
      return {
        ...IDENTITY,
        clip: {
          x: dx < 0 ? width - w : 0,
          y: dy < 0 ? height - h : 0,
          width: w,
          height: h,
        },
      };
    }
    case "zoom":
      return role === "in"
        ? { ...IDENTITY, opacity: p, scale: interpolate(p, [0, 1], [1.15, 1]) }
        : { ...IDENTITY, opacity: 1 - p * 0.6, scale: interpolate(p, [0, 1], [1, 0.92]) };
  }
}

// ─── Layers ────────────────────────────────────────────────────────────────

export interface LayerState {
  x: number;
  y: number;
  opacity: number;
  scale: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  blur: number;
  width: number | undefined;
  height: number | undefined;
  /** Frame relative to the layer's start. */
  localFrame: number;
  durationInFrames: number;
}

/** Value of a keyframed property at `frame` (relative to the layer start). */
export function sampleKeyframes(
  keyframes: readonly { frame: number; value: number; easing: Parameters<typeof ease>[0] }[],
  frame: number,
): number {
  const sorted = [...keyframes].sort((a, b) => a.frame - b.frame);
  const first = sorted[0]!;
  if (frame <= first.frame) return first.value;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (frame <= b.frame)
      return interpolate(frame, [a.frame, b.frame], [a.value, b.value], a.easing);
  }
  return sorted[sorted.length - 1]!.value;
}

/**
 * The animated state of a layer at a scene-local frame, or `null` when the
 * layer is not on screen.
 */
export function evaluateLayer(
  layer: Layer,
  sceneFrame: number,
  sceneDuration: number,
): LayerState | null {
  const duration = Math.min(
    layer.durationInFrames ?? sceneDuration - layer.from,
    sceneDuration - layer.from,
  );
  const local = sceneFrame - layer.from;
  if (duration <= 0 || local < 0 || local >= duration) return null;

  const state: LayerState = {
    x: layer.x,
    y: layer.y,
    opacity: layer.opacity,
    scale: layer.scale,
    scaleX: 1,
    scaleY: 1,
    rotation: layer.rotation,
    blur: layer.blur,
    width: "width" in layer ? layer.width : undefined,
    height: "height" in layer ? layer.height : undefined,
    localFrame: local,
    durationInFrames: duration,
  };

  for (const animation of layer.animations) {
    const value = sampleKeyframes(animation.keyframes, local);
    setProperty(state, animation.property, value);
  }

  if (layer.enter)
    applyPreset(state, layer.enter, clamp01((local + 1) / layer.enter.durationInFrames));
  if (layer.exit) {
    const exitStart = duration - layer.exit.durationInFrames;
    if (local >= exitStart)
      applyPreset(state, layer.exit, clamp01((duration - 1 - local) / layer.exit.durationInFrames));
  }

  return state;
}

function setProperty(state: LayerState, property: AnimatableProperty, value: number) {
  if (property === "opacity") state.opacity = clamp01(value);
  else if (property === "blur") state.blur = Math.max(0, value);
  else state[property] = value;
}

/** Applies an enter/exit preset; `t` is 0 (hidden) → 1 (fully shown) before easing. */
function applyPreset(state: LayerState, preset: NonNullable<Layer["enter"]>, t: number) {
  const p = ease(preset.easing, t);
  const remaining = 1 - p;
  const fade = clamp01(p);
  switch (preset.type) {
    case "fade":
      state.opacity *= fade;
      break;
    case "slideUp":
      state.y += preset.distance * remaining;
      state.opacity *= fade;
      break;
    case "slideDown":
      state.y -= preset.distance * remaining;
      state.opacity *= fade;
      break;
    case "slideLeft":
      state.x += preset.distance * remaining;
      state.opacity *= fade;
      break;
    case "slideRight":
      state.x -= preset.distance * remaining;
      state.opacity *= fade;
      break;
    case "pop":
      state.scale *= 0.6 + 0.4 * p;
      state.opacity *= clamp01(t * 2);
      break;
    case "zoom":
      state.scale *= 1.3 - 0.3 * p;
      state.opacity *= fade;
      break;
    case "blur":
      state.blur += 24 * remaining;
      state.opacity *= fade;
      break;
  }
}

/** Number of characters to show for a typewriter text layer. */
export function getVisibleCharacters(
  text: string,
  localFrame: number,
  typewriterFrames?: number,
): number {
  const chars = Array.from(text).length;
  if (!typewriterFrames) return chars;
  return Math.round(chars * clamp01((localFrame + 1) / typewriterFrames));
}

/** Stroke drawing progress 0–1 for shapes with `drawFrames`. */
export function getDrawProgress(localFrame: number, drawFrames?: number): number {
  return drawFrames ? ease("easeInOut", (localFrame + 1) / drawFrames) : 1;
}

// ─── Subtitles & audio ─────────────────────────────────────────────────────

export function getActiveSubtitle(cues: readonly SubtitleCue[], frame: number): SubtitleCue | null {
  return cues.find((cue) => frame >= cue.startFrame && frame < cue.endFrame) ?? null;
}

export interface AudioWindow {
  start: number;
  /** Exclusive. */
  end: number;
}

export function getAudioWindow(track: AudioTrack, compositionDuration: number): AudioWindow {
  const end = Math.min(
    compositionDuration,
    track.startFrame + (track.durationInFrames ?? compositionDuration),
  );
  return { start: track.startFrame, end: Math.max(track.startFrame, end) };
}

/** Track gain at a global frame, including fades. */
export function getAudioVolume(
  track: AudioTrack,
  frame: number,
  compositionDuration: number,
): number {
  const { start, end } = getAudioWindow(track, compositionDuration);
  if (frame < start || frame >= end) return 0;
  let gain = track.volume;
  if (track.fadeInFrames > 0) gain *= clamp01((frame - start) / track.fadeInFrames);
  if (track.fadeOutFrames > 0) gain *= clamp01((end - frame) / track.fadeOutFrames);
  return gain;
}
