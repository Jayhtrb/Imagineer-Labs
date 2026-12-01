import {
  cuesFromWordTimings,
  parseComposition,
  SCHEMA_VERSION,
  type CompositionInput,
  type ParseResult,
} from "@imagineer/video-core";
import { estimateWordTimings } from "@imagineer/voice";
import { resolveFormat, type PlatformPreset } from "./presets";
import type { Brief, CreativeDocument, Narration, Storyboard, StoryboardScene } from "./schemas";
import { moodSoundtrack, PALETTE_PRESETS, proceduralArtwork, type Palette } from "./style";

/** Spoken length estimate: ~2.5 words/s at pace 1, plus a short breath. */
export function estimateSpeechSeconds(
  narration: Pick<Narration, "text" | "pace"> | null | undefined,
): number {
  if (!narration) return 0;
  const words = narration.text.split(/\s+/).filter(Boolean).length;
  return words / (2.5 * narration.pace) + 0.4;
}

/** Greedy word wrap to a character budget; never splits words. */
export function wrapText(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (!line) line = word;
    else if ((line + " " + word).length <= maxChars) line += " " + word;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Fits text into a box: wraps, and shrinks the font until it fits `maxLines`. */
export function fitText(text: string, boxWidth: number, fontSize: number, maxLines: number) {
  let size = fontSize;
  for (let i = 0; i < 6; i++) {
    const maxChars = Math.max(8, Math.floor(boxWidth / (size * 0.54)));
    const lines = wrapText(text, maxChars);
    if (lines.length <= maxLines || i === 5)
      return { text: lines.join("\n"), lines: lines.length, fontSize: Math.round(size) };
    size *= 0.86;
  }
  return { text, lines: 1, fontSize: Math.round(size) };
}

export interface NarrationPlanItem {
  sceneId: string;
  speaker: string;
  text: string;
  emotion: Narration["emotion"];
  pace: number;
}

export interface CompileOptions {
  /** Scale the canvas (e.g. 0.5 for fast previews). */
  scale?: number;
  /** Add caption cues estimated from narration (replaced when real voice takes are placed). */
  estimatedSubtitles?: boolean;
  /** Extend scenes whose narration would not fit. */
  fitNarration?: boolean;
}

export interface CompileResult {
  composition: CompositionInput;
  narration: NarrationPlanItem[];
  /** Scenes extended to fit narration: id → seconds added. */
  extended: Record<string, number>;
}

type Layer = NonNullable<CompositionInput["scenes"][number]["layers"]>[number];

const ENTRANCE_PRESET = {
  fade: "fade",
  slide: "slideUp",
  pop: "pop",
  zoom: "zoom",
  blur: "blur",
  typewriter: "fade",
} as const;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

interface Frame {
  W: number;
  H: number;
  S: number;
  portrait: boolean;
  left: number;
  right: number;
  top: number;
  bottom: number;
  cx: number;
  cy: number;
  width: number;
  fps: number;
}

function frameFor(width: number, height: number, fps: number, preset: PlatformPreset): Frame {
  const S = Math.min(width, height) / 1080;
  const left = width * 0.08;
  const right = width * 0.92;
  const top = height * Math.max(0.06, preset.safeArea.top);
  const bottom = height * (1 - Math.max(0.1, preset.safeArea.bottom));
  return {
    W: width,
    H: height,
    S,
    portrait: height > width * 1.1,
    left,
    right,
    top,
    bottom,
    cx: width / 2,
    cy: (top + bottom) / 2,
    width: right - left,
    fps,
  };
}

/** Builds the layers for one scene from its visual direction. */
function sceneLayers(
  scene: StoryboardScene,
  f: Frame,
  palette: Palette,
  duration: number,
  artworkId: string | null,
): Layer[] {
  const { visual, animation } = scene;
  const r = (v: number) => Math.round(v * 100) / 100;
  const enterFor = (delaySeconds: number) => ({
    from: Math.round(delaySeconds * f.fps),
    enter: {
      type: ENTRANCE_PRESET[animation.entrance],
      durationInFrames: Math.round(0.5 * f.fps),
      easing: animation.entrance === "pop" ? ("easeOutBack" as const) : ("easeOut" as const),
      distance: r(50 * f.S),
    },
  });
  const emphasis = (): Pick<Layer, "animations"> => {
    if (animation.emphasis === "pulse") {
      const a = Math.round(0.6 * f.fps);
      return {
        animations: [
          {
            property: "scale",
            keyframes: [
              { frame: a, value: 1, easing: "easeInOut" },
              { frame: a + Math.round(0.4 * f.fps), value: 1.05, easing: "easeInOut" },
              { frame: a + Math.round(0.8 * f.fps), value: 1, easing: "linear" },
            ],
          },
        ],
      };
    }
    if (animation.emphasis === "float") {
      return {
        animations: [
          {
            property: "rotation",
            keyframes: [
              { frame: 0, value: -1, easing: "easeInOut" },
              { frame: duration, value: 1, easing: "linear" },
            ],
          },
        ],
      };
    }
    return { animations: [] };
  };
  const headlineFill = {
    type: "linear" as const,
    angle: 90,
    stops: [
      { offset: 0, color: palette.text },
      { offset: 1, color: palette.text },
    ],
  };
  const typewriter = animation.entrance === "typewriter";
  const layers: Layer[] = [];
  const text = (
    id: string,
    value: string,
    x: number,
    y: number,
    size: number,
    opts: Partial<Extract<Layer, { type: "text" }>> = {},
    delay = 0,
  ): Layer => ({
    id,
    type: "text",
    text: value,
    x: r(x),
    y: r(y),
    fontSize: Math.round(size),
    fill: palette.text,
    ...enterFor(delay),
    // Typewriter entrance reveals the headline in every layout.
    ...(typewriter && id === "headline"
      ? { typewriterFrames: Math.round(Math.min(2, duration / f.fps / 2) * f.fps) }
      : {}),
    ...opts,
  });

  // Background accents.
  if (visual.background === "glow") {
    for (const [i, color] of [palette.primary, palette.accent].entries()) {
      layers.push({
        id: `glow-${i}`,
        type: "shape",
        shape: "ellipse",
        x: r(i ? f.W * 0.78 : f.W * 0.22),
        y: r(i ? f.H * 0.72 : f.H * 0.3),
        width: r(Math.max(f.W, f.H) * 0.55),
        height: r(Math.max(f.W, f.H) * 0.55),
        opacity: 0.35,
        fill: {
          type: "radial",
          stops: [
            { offset: 0, color },
            { offset: 1, color: "transparent" },
          ],
        },
        animations: [
          {
            property: "x",
            keyframes: [
              { frame: 0, value: r(i ? f.W * 0.78 : f.W * 0.22), easing: "easeInOut" },
              { frame: duration, value: r(i ? f.W * 0.72 : f.W * 0.28), easing: "linear" },
            ],
          },
        ],
      });
    }
  }

  const headlineSize =
    (visual.layout === "title" || visual.layout === "cta"
      ? 104
      : visual.layout === "statement"
        ? 84
        : 68) * f.S;
  const centerAligned = (visual.layout !== "bullets" && visual.layout !== "split") || f.portrait;

  switch (visual.layout) {
    case "title":
    case "statement":
    case "cta": {
      const h = fitText(
        visual.headline,
        f.width * (f.portrait ? 1 : 0.85),
        headlineSize,
        f.portrait ? 5 : 3,
      );
      const blockH = h.lines * h.fontSize * 1.2;
      let y = f.cy - (visual.subtext ? blockH * 0.25 : 0);
      if (visual.layout === "statement") {
        layers.push(
          text("quote", "“", f.cx, y - blockH / 2 - 70 * f.S, 220 * f.S, {
            fill: palette.primary,
            fontWeight: 800,
          }),
        );
      }
      layers.push(
        text("headline", h.text, f.cx, y, h.fontSize, {
          fontWeight: 800,
          fill:
            visual.layout === "title"
              ? {
                  ...headlineFill,
                  stops: [
                    { offset: 0, color: palette.text },
                    { offset: 1, color: palette.primary },
                  ],
                }
              : palette.text,
          ...emphasis(),
        }),
      );
      y += blockH / 2 + 50 * f.S;
      if (visual.layout === "title" && animation.emphasis === "draw") {
        layers.push({
          id: "underline",
          type: "shape",
          shape: "line",
          from: Math.round(0.5 * f.fps),
          x: r(f.cx),
          y: r(y - 10 * f.S),
          width: r(260 * f.S),
          height: 0,
          stroke: palette.primary,
          strokeWidth: r(6 * f.S),
          fill: "transparent",
          drawFrames: Math.round(0.8 * f.fps),
        });
        y += 30 * f.S;
      }
      if (visual.layout === "cta") {
        const label = visual.items?.[0] ?? visual.subtext ?? "Learn more";
        const w = Math.min(f.width, (label.length * 0.6 * 44 + 120) * f.S);
        layers.push({
          id: "button",
          type: "shape",
          shape: "rect",
          x: r(f.cx),
          y: r(y + 40 * f.S),
          width: r(w),
          height: r(104 * f.S),
          cornerRadius: r(52 * f.S),
          fill: {
            type: "linear",
            angle: 90,
            stops: [
              { offset: 0, color: palette.primary },
              { offset: 1, color: palette.accent },
            ],
          },
          ...enterFor(0.4),
          enter: {
            type: "pop",
            durationInFrames: Math.round(0.5 * f.fps),
            easing: "easeOutBack",
            distance: 0,
          },
        });
        layers.push(
          text(
            "button-label",
            label.slice(0, 40),
            f.cx,
            y + 40 * f.S,
            44 * f.S,
            { fontWeight: 700, fill: palette.background },
            0.5,
          ),
        );
        y += 140 * f.S;
        if (visual.subtext && visual.subtext !== label)
          layers.push(
            text(
              "subtext",
              visual.subtext,
              f.cx,
              y + 30 * f.S,
              34 * f.S,
              { fill: palette.muted, fontWeight: 500 },
              0.7,
            ),
          );
      } else if (visual.subtext) {
        const s = fitText(visual.subtext, f.width * 0.8, 40 * f.S, 2);
        layers.push(
          text(
            "subtext",
            s.text,
            f.cx,
            y + 20 * f.S,
            s.fontSize,
            { fill: palette.muted, fontWeight: 500 },
            0.4,
          ),
        );
      }
      break;
    }
    case "bullets":
    case "steps": {
      const items = (visual.items ?? [visual.subtext ?? visual.headline]).slice(
        0,
        visual.layout === "steps" ? 4 : 5,
      );
      const h = fitText(visual.headline, f.width, headlineSize, 2);
      const headY = f.top + h.lines * h.fontSize * 0.6 + 40 * f.S;
      // Landscape lists sit as a centred block (left-aligned inside it) rather than hugging the left edge.
      const longest = Math.max(
        ...items.map((t) => Math.min(t.length, Math.floor(f.width / (46 * f.S * 0.54)))),
        ...h.text.split("\n").map((l) => l.length * (h.fontSize / (46 * f.S))),
      );
      const blockLeft = Math.max(f.left, f.cx - (longest * 46 * f.S * 0.54 + 70 * f.S) / 2);
      layers.push(
        text("headline", h.text, centerAligned ? f.cx : blockLeft, headY, h.fontSize, {
          fontWeight: 700,
          align: centerAligned ? "middle" : "start",
          anchorX: centerAligned ? 0.5 : 0,
          ...emphasis(),
        }),
      );
      const horizontal = visual.layout === "steps" && !f.portrait;
      let areaTop = headY + h.lines * h.fontSize * 0.6 + 60 * f.S;
      let areaH = f.bottom - areaTop;
      if (f.portrait) {
        // Tall canvases: centre the headline + list as one block instead of top-aligning it.
        const blockH = Math.min(170 * f.S, areaH / items.length) * items.length;
        const shift = Math.max(0, (areaH - blockH) * 0.4);
        const headline = layers[layers.length - 1]!;
        headline.y = r((headline.y ?? 0) + shift);
        areaTop += shift;
        areaH = blockH;
      }
      items.forEach((item, i) => {
        const delay = 0.35 + i * 0.25;
        if (horizontal) {
          const colW = f.width / items.length;
          const x = f.left + colW * (i + 0.5);
          const y = areaTop + areaH * 0.4;
          layers.push({
            id: `step-dot-${i}`,
            type: "shape",
            shape: "ellipse",
            x: r(x),
            y: r(y),
            width: r(110 * f.S),
            height: r(110 * f.S),
            fill: i % 2 ? palette.accent : palette.primary,
            ...enterFor(delay),
            enter: {
              type: "pop",
              durationInFrames: Math.round(0.45 * f.fps),
              easing: "easeOutBack",
              distance: 0,
            },
          });
          layers.push(
            text(
              `step-num-${i}`,
              String(i + 1),
              x,
              y,
              52 * f.S,
              { fontWeight: 800, fill: palette.background },
              delay,
            ),
          );
          const t = fitText(item, colW * 0.9, 36 * f.S, 3);
          layers.push(
            text(
              `item-${i}`,
              t.text,
              x,
              y + 120 * f.S,
              t.fontSize,
              { fontWeight: 600 },
              delay + 0.1,
            ),
          );
        } else {
          const rowH = Math.min(f.portrait ? 170 * f.S : 150 * f.S, areaH / items.length);
          const y = areaTop + rowH * (i + 0.5);
          const textX =
            (centerAligned ? (f.portrait ? f.left : f.cx - f.width * 0.3) : blockLeft) + 70 * f.S;
          const markerX = textX - 50 * f.S;
          if (visual.layout === "steps") {
            layers.push({
              id: `step-dot-${i}`,
              type: "shape",
              shape: "ellipse",
              x: r(markerX),
              y: r(y),
              width: r(64 * f.S),
              height: r(64 * f.S),
              fill: i % 2 ? palette.accent : palette.primary,
              ...enterFor(delay),
            });
            layers.push(
              text(
                `step-num-${i}`,
                String(i + 1),
                markerX,
                y,
                34 * f.S,
                { fontWeight: 800, fill: palette.background },
                delay,
              ),
            );
          } else {
            layers.push({
              id: `bullet-${i}`,
              type: "shape",
              shape: "rect",
              x: r(markerX),
              y: r(y),
              width: r(22 * f.S),
              height: r(22 * f.S),
              cornerRadius: r(6 * f.S),
              fill: i % 2 ? palette.accent : palette.primary,
              ...enterFor(delay),
            });
          }
          const t = fitText(item, f.right - textX, 46 * f.S, 2);
          layers.push(
            text(
              `item-${i}`,
              t.text,
              textX,
              y,
              t.fontSize,
              { align: "start", anchorX: 0, fontWeight: 600 },
              delay,
            ),
          );
        }
      });
      break;
    }
    case "stat": {
      const value = visual.stat?.value ?? visual.headline.slice(0, 12);
      const label = visual.stat?.label ?? visual.subtext ?? "";
      const h = fitText(visual.headline, f.width * 0.9, 56 * f.S, 2);
      layers.push(
        text("headline", h.text, f.cx, f.cy - 230 * f.S, h.fontSize, {
          fontWeight: 600,
          fill: palette.muted,
        }),
      );
      layers.push(
        text(
          "stat",
          value,
          f.cx,
          f.cy,
          240 * f.S,
          {
            fontWeight: 800,
            fill: {
              type: "linear",
              angle: 90,
              stops: [
                { offset: 0, color: palette.primary },
                { offset: 1, color: palette.accent },
              ],
            },
            ...emphasis(),
          },
          0.2,
        ),
      );
      if (label)
        layers.push(
          text(
            "stat-label",
            fitText(label, f.width * 0.8, 44 * f.S, 2).text,
            f.cx,
            f.cy + 170 * f.S,
            44 * f.S,
            { fontWeight: 600 },
            0.5,
          ),
        );
      const barW = f.width * 0.6;
      layers.push({
        id: "bar-bg",
        type: "shape",
        shape: "rect",
        from: Math.round(0.6 * f.fps),
        x: r(f.cx),
        y: r(f.cy + 260 * f.S),
        width: r(barW),
        height: r(12 * f.S),
        cornerRadius: r(6 * f.S),
        fill: palette.surface,
      });
      layers.push({
        id: "bar",
        type: "shape",
        shape: "rect",
        from: Math.round(0.6 * f.fps),
        x: r(f.cx - barW / 2),
        y: r(f.cy + 260 * f.S),
        anchorX: 0,
        width: 0,
        height: r(12 * f.S),
        cornerRadius: r(6 * f.S),
        fill: {
          type: "linear",
          angle: 90,
          stops: [
            { offset: 0, color: palette.primary },
            { offset: 1, color: palette.accent },
          ],
        },
        animations: [
          {
            property: "width",
            keyframes: [
              { frame: 0, value: 0, easing: "easeInOut" },
              { frame: Math.round(1.4 * f.fps), value: r(barW * 0.8), easing: "linear" },
            ],
          },
        ],
      });
      break;
    }
    case "split": {
      const artSize = f.portrait
        ? Math.min(f.width * 0.9, (f.bottom - f.top) * 0.5)
        : Math.min((f.bottom - f.top) * 0.78, f.width * 0.42);
      const artX = f.portrait ? f.cx : f.left + artSize / 2;
      const artY = f.portrait ? f.top + artSize / 2 + 20 * f.S : f.cy;
      if (artworkId) {
        layers.push({
          id: "art",
          type: "image",
          assetId: artworkId,
          x: r(artX),
          y: r(artY),
          width: r(artSize),
          height: r(artSize),
          cornerRadius: r(32 * f.S),
          ...enterFor(0),
          enter: {
            type: "zoom",
            durationInFrames: Math.round(0.6 * f.fps),
            easing: "easeOut",
            distance: 0,
          },
          animations: [
            {
              property: "scale",
              keyframes: [
                { frame: 0, value: 1, easing: "linear" },
                { frame: duration, value: 1.05, easing: "linear" },
              ],
            },
          ],
        });
      }
      const textX = f.portrait ? f.cx : artX + artSize / 2 + 60 * f.S;
      const textW = f.portrait ? f.width : f.right - textX;
      const textY = f.portrait
        ? artY + artSize / 2 + (f.bottom - (artY + artSize / 2)) * 0.4
        : f.cy - 40 * f.S;
      const h = fitText(visual.headline, textW, 72 * f.S, 3);
      layers.push(
        text(
          "headline",
          h.text,
          textX,
          textY,
          h.fontSize,
          {
            fontWeight: 700,
            align: f.portrait ? "middle" : "start",
            anchorX: f.portrait ? 0.5 : 0,
            ...emphasis(),
          },
          0.2,
        ),
      );
      if (visual.subtext) {
        const s = fitText(visual.subtext, textW, 38 * f.S, 3);
        layers.push(
          text(
            "subtext",
            s.text,
            textX,
            textY + (h.lines * h.fontSize * 0.6 + 50 * f.S),
            s.fontSize,
            {
              fill: palette.muted,
              fontWeight: 500,
              align: f.portrait ? "middle" : "start",
              anchorX: f.portrait ? 0.5 : 0,
            },
            0.45,
          ),
        );
      }
      if (animation.emphasis === "draw") {
        layers.push({
          id: "accent-line",
          type: "shape",
          shape: "line",
          from: Math.round(0.6 * f.fps),
          x: r(f.portrait ? f.cx : textX + 120 * f.S),
          y: r(textY - h.lines * h.fontSize * 0.6 - 30 * f.S),
          width: r(240 * f.S),
          height: 0,
          stroke: palette.primary,
          strokeWidth: r(6 * f.S),
          fill: "transparent",
          drawFrames: Math.round(0.8 * f.fps),
        });
      }
      break;
    }
  }
  return layers;
}

function backgroundFill(kind: StoryboardScene["visual"]["background"], palette: Palette) {
  switch (kind) {
    case "solid":
    case "glow":
      return palette.background;
    case "gradient":
      return {
        type: "linear" as const,
        angle: 160,
        stops: [
          { offset: 0, color: palette.background },
          { offset: 1, color: palette.surface },
        ],
      };
    case "radial":
      return {
        type: "radial" as const,
        cx: 0.5,
        cy: 0.45,
        r: 0.8,
        stops: [
          { offset: 0, color: palette.surface },
          { offset: 1, color: palette.background },
        ],
      };
  }
}

/**
 * Compiles a storyboard into a video-core composition (deterministic). Narration
 * becomes a plan for the Voice Engine; audio is added after approval.
 */
export function compileStoryboard(
  brief: Brief,
  storyboard: Storyboard,
  options: CompileOptions = {},
): CompileResult {
  const { width, height, fps, preset } = resolveFormat(
    brief.platform,
    brief.aspect,
    options.scale ?? 1,
  );
  const f = frameFor(width, height, fps, preset);
  const palette = PALETTE_PRESETS[storyboard.palette];
  const fitNarration = options.fitNarration ?? true;
  const assets: CompositionInput["assets"] = {};
  const extended: Record<string, number> = {};
  const narration: NarrationPlanItem[] = [];
  const subtitles: NonNullable<CompositionInput["subtitles"]> = [];

  let cursor = 0;
  let prev = 0;
  const scenes = storyboard.scenes.map((scene, index) => {
    const speech = estimateSpeechSeconds(scene.narration);
    let seconds = scene.durationSeconds;
    if (fitNarration && speech + 0.3 > seconds) {
      extended[scene.id] = Math.round((speech + 0.3 - seconds) * 10) / 10;
      seconds = speech + 0.3;
    }
    const duration = Math.max(1, Math.round(seconds * fps));
    let artworkId: string | null = null;
    if (scene.visual.layout === "split") {
      artworkId = `art-${scene.id}`;
      assets[artworkId] = {
        kind: "image",
        src: proceduralArtwork(
          hash(`${storyboard.title}:${scene.id}:${scene.visual.headline}`),
          palette,
        ),
      };
    }

    let transitionIn: CompositionInput["scenes"][number]["transitionIn"];
    if (index > 0 && scene.transition.type !== "cut" && scene.transition.durationSeconds > 0) {
      const frames = Math.min(
        Math.round(scene.transition.durationSeconds * fps),
        Math.floor(Math.min(prev, duration) / 2),
      );
      if (frames >= 1)
        transitionIn = {
          type: scene.transition.type,
          durationInFrames: frames,
          direction: scene.transition.direction,
          easing: "easeInOut",
        };
    }
    const start = cursor - (transitionIn?.durationInFrames ?? 0);
    cursor = start + duration;
    prev = duration;

    if (scene.narration) {
      narration.push({
        sceneId: scene.id,
        speaker: scene.narration.speaker,
        text: scene.narration.text,
        emotion: scene.narration.emotion,
        pace: scene.narration.pace,
      });
      if (options.estimatedSubtitles ?? true) {
        const offset = Math.round(0.25 * fps);
        const words = estimateWordTimings(scene.narration.text, Math.round((speech - 0.4) * 1000));
        subtitles.push(
          ...cuesFromWordTimings(words, start + offset, fps).filter(
            (c) => c.endFrame <= start + duration,
          ),
        );
      }
    }

    return {
      id: scene.id,
      name: scene.title,
      durationInFrames: duration,
      background: backgroundFill(scene.visual.background, palette),
      ...(transitionIn ? { transitionIn } : {}),
      layers: sceneLayers(scene, f, palette, duration, artworkId),
    };
  });

  const totalSeconds = scenes.reduce((s, sc) => s + sc.durationInFrames, 0) / fps;
  const music = moodSoundtrack(storyboard.music.mood, totalSeconds, storyboard.music.bpm);
  if (music) assets.music = music;

  const composition: CompositionInput = {
    schemaVersion: SCHEMA_VERSION,
    name: storyboard.title.slice(0, 120),
    width,
    height,
    fps,
    background: palette.background,
    scenes,
    assets,
    audio: music
      ? [
          {
            id: "music",
            assetId: "music",
            role: "music",
            volume: 0.8,
            fadeInFrames: Math.round(0.5 * fps),
            fadeOutFrames: Math.round(1.5 * fps),
          },
        ]
      : [],
    subtitles: subtitles.sort((a, b) => a.startFrame - b.startFrame),
    subtitleStyle: {
      burnIn: true,
      fontSize: Math.round(44 * f.S),
      color: "#ffffff",
      background: "rgba(11,12,15,0.72)",
      marginBottom: Math.round(height * Math.max(0.08, preset.safeArea.bottom * 0.9)),
    },
  };
  return { composition, narration, extended };
}

/** Compiles the document's storyboard and validates it against the video-core schema. */
export function buildComposition(
  doc: CreativeDocument,
  options: CompileOptions = {},
): CompileResult & { validation: ParseResult } {
  if (!doc.storyboard) throw new Error("Generate a storyboard first.");
  const result = compileStoryboard(doc.brief, doc.storyboard, options);
  return { ...result, validation: parseComposition(result.composition) };
}
