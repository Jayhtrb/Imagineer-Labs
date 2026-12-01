import type { CompositionInput } from "./schema";
import { SCHEMA_VERSION } from "./schema";

/**
 * "Made in code" — the reference demo composition. Built entirely from data:
 * shapes, text, a procedurally generated SVG image, a synthesized soundtrack
 * and subtitles. No AI or external media is used.
 */

const ORANGE = "#ff6b1a";
const ORANGE_LIGHT = "#ff8a3d";
const PURPLE = "#8b4dff";
const PURPLE_LIGHT = "#9f75ff";
const GRAPHITE_950 = "#0b0c0f";
const GRAPHITE_900 = "#131519";
const FOREGROUND = "#f5f6f8";
const MUTED = "#a6adbb";

/** A geometric artwork generated in code and embedded as an SVG data URI. */
export function createDemoArtwork(size = 600): string {
  const cells: string[] = [];
  const n = 6;
  const step = size / n;
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const k = (row * 7 + col * 3) % 5;
      const x = col * step;
      const y = row * step;
      const color = [ORANGE, PURPLE, ORANGE_LIGHT, PURPLE_LIGHT, "#23262f"][k];
      const shape =
        k % 2 === 0
          ? `<circle cx="${x + step / 2}" cy="${y + step / 2}" r="${step * 0.36}" fill="${color}" opacity="0.92"/>`
          : `<path d="M${x} ${y + step}A${step} ${step} 0 0 1 ${x + step} ${y}L${x + step} ${y + step}Z" fill="${color}" opacity="0.85"/>`;
      cells.push(shape);
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" fill="${GRAPHITE_900}"/>${cells.join("")}</svg>`;
  return `data:image/svg+xml;base64,${toBase64(svg)}`;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 for ASCII text, without relying on Buffer (Node) or btoa (browser). */
function toBase64(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 3) {
    const a = text.charCodeAt(i) & 0xff;
    const b = i + 1 < text.length ? text.charCodeAt(i + 1) & 0xff : 0;
    const c = i + 2 < text.length ? text.charCodeAt(i + 2) & 0xff : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    out += i + 1 < text.length ? B64[(n >> 6) & 63]! : "=";
    out += i + 2 < text.length ? B64[n & 63]! : "=";
  }
  return out;
}

/** A calm four-chord progression with an arpeggio, as synth notes. */
function demoSoundtrack(seconds: number) {
  const chords = [
    [48, 55, 60, 64], // C
    [45, 52, 57, 60], // Am
    [41, 48, 53, 57], // F
    [43, 50, 55, 59], // G
  ];
  const barSeconds = 2;
  const notes: { time: number; duration: number; midi: number; velocity: number }[] = [];
  for (let bar = 0; bar * barSeconds < seconds; bar++) {
    const chord = chords[bar % chords.length]!;
    const t = bar * barSeconds;
    for (const midi of chord)
      notes.push({ time: t, duration: barSeconds * 0.95, midi, velocity: 0.35 });
    for (let i = 0; i < 8; i++) {
      const time = t + i * (barSeconds / 8);
      if (time >= seconds) break;
      notes.push({
        time,
        duration: 0.18,
        midi: chord[i % 4]! + 12 + (i >= 4 ? 12 : 0),
        velocity: 0.45,
      });
    }
  }
  return notes;
}

export interface DemoOptions {
  width?: number;
  height?: number;
  fps?: number;
}

export function createDemoComposition({
  width = 1280,
  height = 720,
  fps = 30,
}: DemoOptions = {}): CompositionInput {
  // Designed on a 1280×720 canvas, then scaled uniformly and centred.
  const s = Math.min(width / 1280, height / 720);
  const ox = (width - 1280 * s) / 2;
  const oy = (height - 720 * s) / 2;
  const X = (v: number) => Math.round((ox + v * s) * 100) / 100;
  const Y = (v: number) => Math.round((oy + v * s) * 100) / 100;
  const S = (v: number) => Math.round(v * s * 100) / 100;
  const F = (seconds: number) => Math.round(seconds * fps);

  const glow = (id: string, x: number, y: number, size: number, color: string, drift: number) => ({
    id,
    type: "shape" as const,
    shape: "ellipse" as const,
    x: X(x),
    y: Y(y),
    width: S(size),
    height: S(size),
    fill: {
      type: "radial" as const,
      stops: [
        { offset: 0, color: color },
        { offset: 1, color: "rgba(11,12,15,0)" },
      ],
    },
    opacity: 0.55,
    animations: [
      {
        property: "x" as const,
        keyframes: [
          { frame: 0, value: X(x), easing: "easeInOut" as const },
          { frame: F(4), value: X(x + drift), easing: "easeInOut" as const },
        ],
      },
    ],
  });

  const durations = { intro: F(3.5), shapes: F(3), features: F(3.5), specs: F(3), outro: F(3) };
  const t = { slide: F(0.5), wipe: F(0.5), fade: F(0.4), zoom: F(0.5) };
  const total =
    durations.intro +
    durations.shapes +
    durations.features +
    durations.specs +
    durations.outro -
    (t.slide + t.wipe + t.fade + t.zoom);
  const seconds = total / fps;

  const sceneStart = {
    shapes: durations.intro - t.slide,
    features: durations.intro - t.slide + durations.shapes - t.wipe,
  };
  const specsStart = sceneStart.features + durations.features - t.fade;
  const outroStart = specsStart + durations.specs - t.zoom;

  return {
    schemaVersion: SCHEMA_VERSION,
    name: "Made in code — Imagineer Labs demo",
    width,
    height,
    fps,
    background: GRAPHITE_950,
    assets: {
      artwork: { kind: "image", src: createDemoArtwork() },
      soundtrack: {
        kind: "synth",
        durationSeconds: Math.ceil(seconds) + 1,
        waveform: "triangle",
        attack: 0.02,
        release: 0.6,
        gain: 0.22,
        notes: demoSoundtrack(Math.ceil(seconds) + 1),
      },
    },
    audio: [
      {
        id: "music",
        assetId: "soundtrack",
        startFrame: 0,
        volume: 0.9,
        fadeInFrames: F(0.5),
        fadeOutFrames: F(1.2),
      },
    ],
    subtitles: [
      {
        startFrame: F(0.4),
        endFrame: durations.intro - F(0.2),
        text: "Welcome to the Imagineer Labs video engine.",
      },
      {
        startFrame: sceneStart.shapes + F(0.3),
        endFrame: sceneStart.features,
        text: "Every frame is described as data and drawn with React.",
      },
      {
        startFrame: sceneStart.features + F(0.3),
        endFrame: specsStart,
        text: "Text, shapes, images, transitions, audio and subtitles.",
      },
      {
        startFrame: specsStart + F(0.3),
        endFrame: outroStart,
        text: "Configurable resolution, frame rate and duration.",
      },
      {
        startFrame: outroStart + F(0.3),
        endFrame: total - F(0.2),
        text: "This video was made entirely in code.",
      },
    ],
    scenes: [
      {
        id: "intro",
        name: "Intro",
        durationInFrames: durations.intro,
        background: {
          type: "radial",
          cx: 0.5,
          cy: 0.45,
          r: 0.8,
          stops: [
            { offset: 0, color: "#1a1d24" },
            { offset: 1, color: GRAPHITE_950 },
          ],
        },
        layers: [
          glow("glow-orange", 330, 250, 620, "rgba(255,107,26,0.45)", 80),
          glow("glow-purple", 950, 470, 680, "rgba(139,77,255,0.5)", -90),
          {
            id: "mark",
            type: "shape",
            shape: "rect",
            x: X(640),
            y: Y(250),
            width: S(132),
            height: S(132),
            cornerRadius: S(36),
            fill: {
              type: "linear",
              angle: 135,
              stops: [
                { offset: 0, color: ORANGE },
                { offset: 1, color: PURPLE },
              ],
            },
            enter: { type: "pop", durationInFrames: F(0.7), easing: "easeOutBack", distance: 0 },
            animations: [
              {
                property: "rotation",
                keyframes: [
                  { frame: 0, value: -12, easing: "easeOut" },
                  { frame: F(0.9), value: 0, easing: "linear" },
                ],
              },
            ],
          },
          {
            id: "mark-i",
            type: "shape",
            shape: "rect",
            from: F(0.35),
            x: X(612),
            y: Y(250),
            width: S(16),
            height: S(64),
            cornerRadius: S(8),
            fill: GRAPHITE_950,
            enter: {
              type: "slideUp",
              durationInFrames: F(0.4),
              easing: "easeOut",
              distance: S(20),
            },
          },
          {
            id: "mark-l1",
            type: "shape",
            shape: "rect",
            from: F(0.45),
            x: X(654),
            y: Y(250),
            width: S(16),
            height: S(64),
            cornerRadius: S(8),
            fill: GRAPHITE_950,
            enter: {
              type: "slideUp",
              durationInFrames: F(0.4),
              easing: "easeOut",
              distance: S(20),
            },
          },
          {
            id: "mark-l2",
            type: "shape",
            shape: "rect",
            from: F(0.55),
            x: X(670),
            y: Y(274),
            width: S(40),
            height: S(16),
            cornerRadius: S(8),
            fill: GRAPHITE_950,
            enter: {
              type: "slideRight",
              durationInFrames: F(0.4),
              easing: "easeOut",
              distance: S(20),
            },
          },
          {
            id: "title",
            type: "text",
            from: F(0.5),
            text: "Imagineer Labs",
            x: X(640),
            y: Y(400),
            fontSize: S(76),
            fontWeight: 800,
            letterSpacing: S(-1.5),
            fill: {
              type: "linear",
              angle: 90,
              stops: [
                { offset: 0, color: FOREGROUND },
                { offset: 0.55, color: "#ffc8a5" },
                { offset: 1, color: PURPLE_LIGHT },
              ],
            },
            enter: {
              type: "slideUp",
              durationInFrames: F(0.6),
              easing: "easeOut",
              distance: S(40),
            },
          },
          {
            id: "tagline",
            type: "text",
            from: F(1.1),
            text: "PROGRAMMATIC VIDEO ENGINE",
            x: X(640),
            y: Y(462),
            fontSize: S(22),
            fontWeight: 600,
            letterSpacing: S(6),
            fill: ORANGE_LIGHT,
            typewriterFrames: F(0.9),
          },
          {
            id: "rule",
            type: "shape",
            shape: "line",
            from: F(1.2),
            x: X(640),
            y: Y(500),
            width: S(260),
            height: 0,
            stroke: "rgba(166,173,187,0.5)",
            strokeWidth: S(2),
            fill: "transparent",
            drawFrames: F(0.8),
          },
        ],
      },
      {
        id: "shapes",
        name: "Shapes & motion",
        durationInFrames: durations.shapes,
        transitionIn: {
          type: "slide",
          durationInFrames: t.slide,
          direction: "left",
          easing: "easeInOut",
        },
        background: GRAPHITE_900,
        layers: [
          {
            id: "h",
            type: "text",
            text: "Shapes & motion",
            x: X(640),
            y: Y(130),
            fontSize: S(54),
            fontWeight: 700,
            fill: FOREGROUND,
            enter: { type: "fade", durationInFrames: F(0.5), easing: "easeOut", distance: 0 },
          },
          ...[0, 1, 2, 3, 4].map((i) => ({
            id: `ball-${i}`,
            type: "shape" as const,
            shape: "ellipse" as const,
            from: F(0.2 + i * 0.12),
            x: X(340 + i * 150),
            y: Y(330),
            width: S(70),
            height: S(70),
            fill: i % 2 ? PURPLE : ORANGE,
            enter: {
              type: "pop" as const,
              durationInFrames: F(0.4),
              easing: "easeOutBack" as const,
              distance: 0,
            },
            animations: [
              {
                property: "y" as const,
                keyframes: [
                  { frame: F(0.4), value: Y(330), easing: "easeOut" as const },
                  { frame: F(0.75), value: Y(260), easing: "easeIn" as const },
                  { frame: F(1.1), value: Y(330), easing: "easeOut" as const },
                  { frame: F(1.4), value: Y(300), easing: "easeIn" as const },
                  { frame: F(1.65), value: Y(330), easing: "linear" as const },
                ],
              },
            ],
          })),
          {
            id: "square",
            type: "shape",
            shape: "rect",
            from: F(0.6),
            x: X(400),
            y: Y(520),
            width: S(110),
            height: S(110),
            cornerRadius: S(20),
            fill: "transparent",
            stroke: ORANGE,
            strokeWidth: S(6),
            enter: { type: "zoom", durationInFrames: F(0.5), easing: "easeOut", distance: 0 },
            animations: [
              {
                property: "rotation",
                keyframes: [
                  { frame: 0, value: 0, easing: "linear" },
                  { frame: F(2.4), value: 180, easing: "linear" },
                ],
              },
            ],
          },
          {
            id: "triangle",
            type: "shape",
            shape: "polygon",
            from: F(0.8),
            x: X(640),
            y: Y(520),
            width: S(130),
            height: S(115),
            points: [
              [0.5, 0],
              [1, 1],
              [0, 1],
            ],
            fill: "rgba(139,77,255,0.18)",
            stroke: PURPLE_LIGHT,
            strokeWidth: S(6),
            drawFrames: F(1),
          },
          {
            id: "pill",
            type: "shape",
            shape: "rect",
            from: F(1),
            x: X(880),
            y: Y(520),
            width: S(200),
            height: S(64),
            cornerRadius: S(32),
            fill: {
              type: "linear",
              angle: 90,
              stops: [
                { offset: 0, color: ORANGE },
                { offset: 1, color: PURPLE },
              ],
            },
            enter: {
              type: "slideLeft",
              durationInFrames: F(0.5),
              easing: "easeOut",
              distance: S(120),
            },
            animations: [
              {
                property: "scaleX",
                keyframes: [
                  { frame: F(0.5), value: 1, easing: "easeInOut" },
                  { frame: F(1.1), value: 1.25, easing: "easeInOut" },
                  { frame: F(1.7), value: 1, easing: "linear" },
                ],
              },
            ],
          },
        ],
      },
      {
        id: "features",
        name: "Text & images",
        durationInFrames: durations.features,
        transitionIn: {
          type: "wipe",
          durationInFrames: t.wipe,
          direction: "right",
          easing: "easeInOut",
        },
        background: {
          type: "linear",
          angle: 135,
          stops: [
            { offset: 0, color: GRAPHITE_950 },
            { offset: 1, color: "#1a1d24" },
          ],
        },
        layers: [
          {
            id: "art",
            type: "image",
            assetId: "artwork",
            x: X(360),
            y: Y(360),
            width: S(400),
            height: S(400),
            cornerRadius: S(28),
            enter: { type: "zoom", durationInFrames: F(0.6), easing: "easeOut", distance: 0 },
            animations: [
              {
                property: "scale",
                keyframes: [
                  { frame: 0, value: 1, easing: "linear" },
                  { frame: F(3.5), value: 1.06, easing: "linear" },
                ],
              },
            ],
          },
          {
            id: "f-h",
            type: "text",
            text: "Built from components",
            x: X(640),
            y: Y(220),
            anchorX: 0,
            align: "start",
            fontSize: S(44),
            fontWeight: 700,
            fill: FOREGROUND,
            enter: {
              type: "slideLeft",
              durationInFrames: F(0.5),
              easing: "easeOut",
              distance: S(60),
            },
          },
          ...[
            "Text with gradients & typewriter",
            "Shapes, strokes & keyframes",
            "Images, audio & subtitles",
          ].map((text, i) => ({
            id: `f-${i}`,
            type: "text" as const,
            from: F(0.4 + i * 0.25),
            text: `●  ${text}`,
            x: X(640),
            y: Y(310 + i * 64),
            anchorX: 0,
            align: "start" as const,
            fontSize: S(28),
            fontWeight: 500 as const,
            fill: i === 1 ? PURPLE_LIGHT : MUTED,
            enter: {
              type: "slideLeft" as const,
              durationInFrames: F(0.45),
              easing: "easeOut" as const,
              distance: S(50),
            },
          })),
        ],
      },
      {
        id: "specs",
        name: "Settings",
        durationInFrames: durations.specs,
        transitionIn: {
          type: "fade",
          durationInFrames: t.fade,
          direction: "left",
          easing: "linear",
        },
        background: GRAPHITE_950,
        layers: [
          {
            id: "spec-k",
            type: "text",
            text: `${width} × ${height}`,
            x: X(640),
            y: Y(280),
            fontSize: S(92),
            fontWeight: 800,
            fill: FOREGROUND,
            enter: { type: "blur", durationInFrames: F(0.6), easing: "easeOut", distance: 0 },
          },
          {
            id: "spec-fps",
            type: "text",
            from: F(0.3),
            text: `${fps} fps  ·  ${seconds.toFixed(1)} seconds  ·  H.264 MP4`,
            x: X(640),
            y: Y(370),
            fontSize: S(30),
            fontWeight: 500,
            fill: MUTED,
            enter: { type: "fade", durationInFrames: F(0.5), easing: "easeOut", distance: 0 },
          },
          {
            id: "bar-bg",
            type: "shape",
            shape: "rect",
            from: F(0.5),
            x: X(640),
            y: Y(460),
            width: S(560),
            height: S(12),
            cornerRadius: S(6),
            fill: "#23262f",
          },
          {
            id: "bar",
            type: "shape",
            shape: "rect",
            from: F(0.5),
            x: X(360),
            y: Y(460),
            anchorX: 0,
            width: 0,
            height: S(12),
            cornerRadius: S(6),
            fill: {
              type: "linear",
              angle: 90,
              stops: [
                { offset: 0, color: ORANGE },
                { offset: 1, color: PURPLE },
              ],
            },
            animations: [
              {
                property: "width",
                keyframes: [
                  { frame: 0, value: 0, easing: "easeInOut" },
                  { frame: F(1.8), value: S(560), easing: "linear" },
                ],
              },
            ],
          },
          {
            id: "pipeline",
            type: "text",
            from: F(0.9),
            text: "React  →  SVG  →  frames  →  FFmpeg",
            x: X(640),
            y: Y(540),
            fontSize: S(24),
            fontWeight: 600,
            letterSpacing: S(1),
            fill: ORANGE_LIGHT,
            enter: {
              type: "slideUp",
              durationInFrames: F(0.5),
              easing: "easeOut",
              distance: S(24),
            },
          },
        ],
      },
      {
        id: "outro",
        name: "Outro",
        durationInFrames: durations.outro,
        transitionIn: {
          type: "zoom",
          durationInFrames: t.zoom,
          direction: "left",
          easing: "easeOut",
        },
        background: {
          type: "radial",
          cx: 0.5,
          cy: 0.5,
          r: 0.75,
          stops: [
            { offset: 0, color: "#22163d" },
            { offset: 1, color: GRAPHITE_950 },
          ],
        },
        layers: [
          glow("o-glow", 640, 360, 760, "rgba(255,107,26,0.25)", 0),
          {
            id: "o-1",
            type: "text",
            text: "Made entirely in code.",
            x: X(640),
            y: Y(330),
            fontSize: S(68),
            fontWeight: 800,
            fill: FOREGROUND,
            enter: { type: "pop", durationInFrames: F(0.6), easing: "easeOutBack", distance: 0 },
          },
          {
            id: "o-2",
            type: "text",
            from: F(0.5),
            text: "No cameras. No stock footage. No AI video APIs.",
            x: X(640),
            y: Y(410),
            fontSize: S(26),
            fontWeight: 500,
            fill: MUTED,
            enter: { type: "fade", durationInFrames: F(0.6), easing: "easeOut", distance: 0 },
          },
          {
            id: "o-brand",
            type: "text",
            from: F(1),
            text: "imagineer labs",
            x: X(640),
            y: Y(500),
            fontSize: S(24),
            fontWeight: 700,
            letterSpacing: S(4),
            fill: {
              type: "linear",
              angle: 90,
              stops: [
                { offset: 0, color: ORANGE },
                { offset: 1, color: PURPLE_LIGHT },
              ],
            },
            enter: {
              type: "slideUp",
              durationInFrames: F(0.5),
              easing: "easeOut",
              distance: S(20),
            },
            exit: { type: "fade", durationInFrames: F(0.5), easing: "easeIn", distance: 0 },
          },
        ],
      },
    ],
  };
}

/** A minimal starting point for new compositions. */
export function createBlankComposition(
  name = "Untitled composition",
  width = 1920,
  height = 1080,
  fps = 30,
): CompositionInput {
  return {
    schemaVersion: SCHEMA_VERSION,
    name,
    width,
    height,
    fps,
    background: GRAPHITE_950,
    scenes: [
      {
        id: "scene-1",
        durationInFrames: fps * 5,
        layers: [
          {
            id: "title",
            type: "text",
            text: name,
            x: width / 2,
            y: height / 2,
            fontSize: Math.round(height / 12),
            fill: FOREGROUND,
            enter: {
              type: "fade",
              durationInFrames: Math.round(fps / 2),
              easing: "easeOut",
              distance: 0,
            },
          },
        ],
      },
    ],
  };
}
