import type { CompositionInput } from "@imagineer/video-core";

/**
 * Eight proof-of-capability scenes built ONLY with the existing composition
 * primitives (shapes, gradients, text, shadows, blur, keyframes, typewriter,
 * stroke draw). They exist to answer one question with evidence: how far can
 * the native SVG/resvg renderer go without a second rendering engine?
 */

const W = 1920;
const H = 1080;
const FPS = 30;
const D = 150; // 5 seconds at 30 fps

type L = Record<string, unknown>;

const BRAND = "#ff6b1a";
const BRAND_LIGHT = "#ff8a3d";
const BRAND_SOFT = "#ffd7b0";
const INK = "#f5f6f8";
const MUTED = "#9aa3b2";
const FAINT = "#6b7280";

function anim(property: string, frames: number[], values: number[], easing = "easeInOut"): L {
  return {
    property,
    keyframes: frames.map((frame, index) => ({ frame, value: values[index], easing })),
  };
}

function text(id: string, value: string, opts: L): L {
  return { id, name: id, type: "text", text: value, x: W / 2, y: H / 2, ...opts };
}

function rect(id: string, opts: L): L {
  return {
    id,
    name: id,
    type: "shape",
    shape: "rect",
    x: W / 2,
    y: H / 2,
    width: 100,
    height: 100,
    ...opts,
  };
}

function ellipse(id: string, opts: L): L {
  return {
    id,
    name: id,
    type: "shape",
    shape: "ellipse",
    x: W / 2,
    y: H / 2,
    width: 100,
    height: 100,
    ...opts,
  };
}

function lineSeg(id: string, x1: number, y1: number, x2: number, y2: number, opts: L = {}): L {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
  return {
    id,
    name: id,
    type: "shape",
    shape: "line",
    x: x1,
    y: y1,
    anchorX: 0,
    anchorY: 0.5,
    width: length,
    height: 0,
    rotation: angle,
    stroke: BRAND,
    strokeWidth: 3,
    ...opts,
  };
}

function scene(id: string, background: unknown, layers: L[], duration = D): L {
  return { id, name: id, durationInFrames: duration, background, layers };
}

function grid(id: string, color: string, step = 96, opacity = 0.25): L[] {
  const lines: L[] = [];
  for (let x = step; x < W; x += step) {
    lines.push(lineSeg(`${id}-v-${x}`, x, 0, x, H, { stroke: color, strokeWidth: 1, opacity }));
  }
  for (let y = step; y < H; y += step) {
    lines.push(lineSeg(`${id}-h-${y}`, 0, y, W, y, { stroke: color, strokeWidth: 1, opacity }));
  }
  return lines;
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

// ── 1. Cinematic title ──────────────────────────────────────────────────────
function cinematicTitle(): L {
  return scene(
    "cinematic",
    {
      type: "radial",
      cx: 0.5,
      cy: 0.45,
      r: 0.9,
      stops: [
        { offset: 0, color: "#141a26" },
        { offset: 1, color: "#05060a" },
      ],
    },
    [
      ellipse("glow-a", {
        x: W / 2,
        y: H * 0.42,
        width: 1100,
        height: 700,
        fill: {
          type: "radial",
          cx: 0.5,
          cy: 0.5,
          r: 0.5,
          stops: [
            { offset: 0, color: "rgba(255,107,26,0.55)" },
            { offset: 1, color: "rgba(255,107,26,0)" },
          ],
        },
        opacity: 0.3,
        animations: [
          anim("opacity", [0, 60, 150], [0.15, 0.42, 0.2]),
          anim("scale", [0, 150], [1, 1.18]),
        ],
      }),
      rect("bar-top", { x: W / 2, y: 44, width: W, height: 88, fill: "#000000" }),
      rect("bar-bottom", { x: W / 2, y: H - 44, width: W, height: 88, fill: "#000000" }),
      text("title", "IMAGINEER", {
        y: H * 0.44,
        fontSize: 132,
        fontWeight: 800,
        letterSpacing: 16,
        fill: {
          type: "linear",
          angle: 90,
          stops: [
            { offset: 0, color: "#ffffff" },
            { offset: 1, color: BRAND_SOFT },
          ],
        },
        shadow: { color: "rgba(0,0,0,0.65)", blur: 40, offsetY: 12 },
        enter: { type: "zoom", durationInFrames: 30, easing: "easeOut", distance: 0 },
        animations: [anim("scale", [0, 150], [1, 1.05]), anim("y", [0, 150], [H * 0.44, H * 0.43])],
      }),
      rect("rule", {
        x: W / 2,
        y: H * 0.55,
        width: 0,
        height: 3,
        fill: BRAND,
        animations: [anim("width", [20, 70], [0, 560], "easeOut")],
      }),
      text("subtitle", "MOTION  ·  STORY  ·  LIGHT", {
        y: H * 0.61,
        fontSize: 30,
        fontWeight: 500,
        letterSpacing: 10,
        fill: MUTED,
        typewriterFrames: 36,
        from: 16,
      }),
      text("meta", "A CINEMATIC TITLE  /  05 SEC  /  30 FPS", {
        y: H - 118,
        fontSize: 18,
        fontWeight: 500,
        letterSpacing: 4,
        fill: FAINT,
        from: 40,
        enter: { type: "fade", durationInFrames: 20, easing: "easeOut", distance: 0 },
      }),
    ],
  );
}

// ── 2. Animated infographic ─────────────────────────────────────────────────
function infographic(): L {
  const cards = [
    { x: 380, value: "2.4M", label: "views generated", pct: 0.82 },
    { x: 960, value: "18×", label: "faster production", pct: 0.64 },
    { x: 1540, value: "97%", label: "render success", pct: 0.97 },
  ];
  const layers: L[] = [
    ...grid("grid", "#1f2937", 120, 0.5),
    text("kicker", "PERFORMANCE  /  2026", {
      x: 160,
      y: 150,
      anchorX: 0,
      align: "start",
      fontSize: 20,
      fontWeight: 600,
      letterSpacing: 6,
      fill: BRAND,
      typewriterFrames: 28,
    }),
    text("headline", "The numbers that\nmoved the studio.", {
      x: 160,
      y: 300,
      anchorX: 0,
      anchorY: 0,
      align: "start",
      fontSize: 76,
      fontWeight: 800,
      lineHeight: 1.05,
      fill: INK,
      from: 8,
      enter: { type: "slideUp", durationInFrames: 24, easing: "easeOut", distance: 60 },
    }),
  ];
  cards.forEach((card, index) => {
    const from = 20 + index * 10;
    layers.push(
      rect(`card-${index}`, {
        x: card.x,
        y: 780,
        width: 420,
        height: 320,
        cornerRadius: 28,
        fill: "#151a22",
        stroke: "#232a36",
        strokeWidth: 1,
        from,
        enter: { type: "slideUp", durationInFrames: 26, easing: "easeOut", distance: 90 },
      }),
      text(`value-${index}`, card.value, {
        x: card.x,
        y: 700,
        fontSize: 84,
        fontWeight: 800,
        fill: BRAND_SOFT,
        typewriterFrames: 30,
        from: from + 6,
      }),
      text(`label-${index}`, card.label, {
        x: card.x,
        y: 780,
        fontSize: 24,
        fontWeight: 500,
        fill: MUTED,
        from: from + 12,
      }),
      rect(`track-${index}`, {
        x: card.x,
        y: 860,
        width: 340,
        height: 10,
        cornerRadius: 5,
        fill: "#232a36",
        from: from + 10,
      }),
      rect(`fill-${index}`, {
        x: card.x - 170 + (340 * card.pct) / 2,
        y: 860,
        width: 0,
        height: 10,
        cornerRadius: 5,
        fill: BRAND,
        from: from + 10,
        animations: [anim("width", [0, 45], [0, 340 * card.pct], "easeOut")],
      }),
    );
  });
  layers.push(
    text("footnote", "Measured on the production render worker", {
      x: 160,
      y: 990,
      anchorX: 0,
      align: "start",
      fontSize: 18,
      fontWeight: 500,
      fill: FAINT,
      from: 70,
    }),
  );
  return scene("infographic", "#0e1116", layers);
}

// ── 3. 3D-style card transitions (2.5D) ─────────────────────────────────────
function cardTransitions(): L {
  const cards = [
    { x: 520, y: 560, rot: -10, title: "SCRIPT", sub: "AI direction", color: "#38bdf8" },
    { x: 960, y: 520, rot: 0, title: "MOTION", sub: "Native engine", color: BRAND },
    { x: 1400, y: 560, rot: 10, title: "RENDER", sub: "FFmpeg pipeline", color: "#a78bfa" },
  ];
  const layers: L[] = [
    ellipse("bg-glow", {
      x: W / 2,
      y: H * 0.7,
      width: 1500,
      height: 700,
      fill: {
        type: "radial",
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        stops: [
          { offset: 0, color: "rgba(56,189,248,0.20)" },
          { offset: 1, color: "rgba(56,189,248,0)" },
        ],
      },
    }),
  ];
  cards.forEach((card, index) => {
    const from = 12 + index * 12;
    layers.push(
      rect(`card-${index}`, {
        x: card.x,
        y: card.y,
        width: 360,
        height: 480,
        cornerRadius: 30,
        rotation: card.rot,
        fill: {
          type: "linear",
          angle: 135,
          stops: [
            { offset: 0, color: "#1b2230" },
            { offset: 1, color: "#0f131b" },
          ],
        },
        stroke: "#2b3444",
        strokeWidth: 2,
        from,
        enter: { type: "slideUp", durationInFrames: 28, easing: "easeOut", distance: 160 },
        animations: [
          anim("rotation", [0, 60], [card.rot * 2, card.rot], "easeOutBack"),
          anim("scale", [0, 60], [0.92, 1], "easeOut"),
          anim("y", [0, 60], [card.y + 40, card.y], "easeOut"),
        ],
      }),
      rect(`card-top-${index}`, {
        x: card.x + (card.rot > 0 ? -20 : card.rot < 0 ? 20 : 0),
        y: card.y - 150,
        width: 120,
        height: 8,
        cornerRadius: 4,
        fill: card.color,
        from: from + 10,
      }),
      text(`card-title-${index}`, card.title, {
        x: card.x,
        y: card.y - 20,
        fontSize: 46,
        fontWeight: 800,
        letterSpacing: 4,
        fill: INK,
        from: from + 14,
      }),
      text(`card-sub-${index}`, card.sub, {
        x: card.x,
        y: card.y + 40,
        fontSize: 22,
        fontWeight: 500,
        fill: MUTED,
        from: from + 20,
      }),
      ellipse(`dot-${index}`, {
        x: card.x,
        y: card.y + 130,
        width: 16,
        height: 16,
        fill: card.color,
        from: from + 18,
        animations: [anim("scale", [0, 40, 80], [0.6, 1.3, 1])],
      }),
    );
  });
  layers.push(
    text("floor", "SCENE TRANSITIONS  ·  2.5D CARDS", {
      y: H - 90,
      fontSize: 18,
      fontWeight: 600,
      letterSpacing: 6,
      fill: FAINT,
      from: 50,
    }),
  );
  return scene("cards", "#0a0d12", layers);
}

// ── 4. Kinetic typography ───────────────────────────────────────────────────
function kineticType(): L {
  const words = [
    { text: "MAKE", y: 330, color: "#ffffff", delay: 0 },
    { text: "IDEAS", y: 520, color: BRAND, delay: 10 },
    { text: "MOVE", y: 710, color: "#38bdf8", delay: 20 },
  ];
  const layers: L[] = [
    ellipse("glow-left", {
      x: 500,
      y: 520,
      width: 900,
      height: 900,
      fill: {
        type: "radial",
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        stops: [
          { offset: 0, color: "rgba(255,107,26,0.30)" },
          { offset: 1, color: "rgba(255,107,26,0)" },
        ],
      },
      animations: [anim("x", [0, 150], [500, 1500])],
    }),
    ellipse("glow-right", {
      x: 1500,
      y: 600,
      width: 800,
      height: 800,
      fill: {
        type: "radial",
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        stops: [
          { offset: 0, color: "rgba(56,189,248,0.25)" },
          { offset: 1, color: "rgba(56,189,248,0)" },
        ],
      },
      animations: [anim("x", [0, 150], [1500, 300])],
    }),
  ];
  words.forEach((word) => {
    layers.push(
      text(`word-${word.text}`, word.text, {
        y: word.y,
        fontSize: 200,
        fontWeight: 800,
        letterSpacing: 8,
        fill: word.color,
        from: word.delay,
        enter: { type: "blur", durationInFrames: 30, easing: "easeOut", distance: 0 },
        animations: [
          anim("scale", [0, 40], [0.82, 1], "easeOutBack"),
          anim("rotation", [0, 40], [-3, 0], "easeOut"),
          anim("x", [0, 150], [W / 2 + 20, W / 2 - 20]),
        ],
      }),
    );
  });
  layers.push(
    text("cta", "IMAGINEER LABS", {
      y: H - 120,
      fontSize: 22,
      fontWeight: 600,
      letterSpacing: 14,
      fill: MUTED,
      typewriterFrames: 30,
      from: 60,
    }),
  );
  return scene("kinetic", "#0b0c0f", layers);
}

// ── 5. Particles and glow ───────────────────────────────────────────────────
function particlesGlow(): L {
  const random = seeded(7);
  const layers: L[] = [
    ellipse("core-glow", {
      x: W / 2,
      y: H / 2,
      width: 900,
      height: 900,
      fill: {
        type: "radial",
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        stops: [
          { offset: 0, color: "rgba(255,138,61,0.75)" },
          { offset: 0.45, color: "rgba(255,107,26,0.22)" },
          { offset: 1, color: "rgba(255,107,26,0)" },
        ],
      },
      animations: [
        anim("scale", [0, 75, 150], [0.9, 1.12, 0.95]),
        anim("opacity", [0, 75, 150], [0.7, 0.95, 0.75]),
      ],
    }),
    ellipse("ring", {
      x: W / 2,
      y: H / 2,
      width: 760,
      height: 760,
      fill: "transparent",
      stroke: "rgba(255,215,176,0.5)",
      strokeWidth: 2,
      drawFrames: 70,
    }),
  ];
  for (let index = 0; index < 26; index++) {
    const x = 260 + random() * (W - 520);
    const y = 200 + random() * (H - 400);
    const size = 8 + random() * 22;
    const drift = (random() - 0.5) * 160;
    const delay = Math.floor(random() * 40);
    layers.push(
      ellipse(`p-${index}`, {
        x,
        y,
        width: size,
        height: size,
        fill: index % 3 === 0 ? "#ffffff" : index % 3 === 1 ? BRAND_LIGHT : "#38bdf8",
        opacity: 0.7,
        from: delay,
        enter: { type: "fade", durationInFrames: 20, easing: "easeOut", distance: 0 },
        animations: [
          anim("y", [0, 90, 150], [y, y + drift, y]),
          anim("x", [0, 90, 150], [x, x + drift * 0.6, x]),
          anim("opacity", [0, 40, 90, 150], [0.2, 0.9, 0.4, 0.7]),
          anim("scale", [0, 60, 120], [0.8, 1.25, 0.9]),
        ],
      }),
    );
  }
  layers.push(
    text("title", "LIGHT  IN  MOTION", {
      y: H - 150,
      fontSize: 64,
      fontWeight: 800,
      letterSpacing: 12,
      fill: INK,
      shadow: { color: "rgba(0,0,0,0.6)", blur: 30, offsetY: 8 },
      from: 30,
      enter: { type: "fade", durationInFrames: 24, easing: "easeOut", distance: 0 },
    }),
  );
  return scene("particles", "#07080b", layers);
}

// ── 6. Animated charts ──────────────────────────────────────────────────────
function charts(): L {
  const bars = [
    { label: "JAN", value: 0.42, color: "#38bdf8" },
    { label: "FEB", value: 0.58, color: "#34d399" },
    { label: "MAR", value: 0.71, color: "#ff8a3d" },
    { label: "APR", value: 0.86, color: BRAND },
    { label: "MAY", value: 0.97, color: "#f472b6" },
  ];
  const baseY = 820;
  const maxH = 420;
  const layers: L[] = [
    ...grid("grid", "#1a2330", 120, 0.4),
    text("kicker", "GROWTH", {
      x: 220,
      y: 190,
      anchorX: 0,
      align: "start",
      fontSize: 20,
      fontWeight: 700,
      letterSpacing: 8,
      fill: BRAND,
      typewriterFrames: 22,
    }),
    text("headline", "Weekly production", {
      x: 220,
      y: 250,
      anchorX: 0,
      align: "start",
      fontSize: 64,
      fontWeight: 800,
      fill: INK,
      from: 6,
    }),
  ];
  bars.forEach((bar, index) => {
    const x = 320 + index * 270;
    const height = maxH * bar.value;
    const from = 14 + index * 8;
    layers.push(
      rect(`bar-${index}`, {
        x,
        y: baseY - height / 2,
        width: 140,
        height: 0,
        cornerRadius: 14,
        fill: bar.color,
        from,
        animations: [anim("height", [0, 50], [0, height], "easeOut")],
      }),
      text(`bar-label-${index}`, bar.label, {
        x,
        y: baseY + 40,
        fontSize: 20,
        fontWeight: 600,
        fill: FAINT,
        from: from + 8,
      }),
      text(`bar-value-${index}`, `${Math.round(bar.value * 100)}K`, {
        x,
        y: baseY - height - 34,
        fontSize: 26,
        fontWeight: 700,
        fill: INK,
        from: from + 20,
        enter: { type: "fade", durationInFrames: 18, easing: "easeOut", distance: 0 },
      }),
    );
  });
  // Line chart overlay with stroke draw.
  const points = bars.map((bar, index) => ({ x: 320 + index * 270, y: baseY - maxH * bar.value }));
  for (let index = 0; index < points.length - 1; index++) {
    const a = points[index]!;
    const b = points[index + 1]!;
    layers.push(
      lineSeg(`line-${index}`, a.x, a.y, b.x, b.y, {
        stroke: "#ffffff",
        strokeWidth: 4,
        drawFrames: 30,
        from: 40 + index * 6,
        opacity: 0.85,
      }),
    );
  }
  layers.push(
    text("axis", "SOURCE  ·  IMAGINEER LABS RENDER TELEMETRY", {
      x: 220,
      y: 980,
      anchorX: 0,
      align: "start",
      fontSize: 16,
      fontWeight: 500,
      letterSpacing: 3,
      fill: FAINT,
      from: 60,
    }),
  );
  return scene("charts", "#0c1017", layers);
}

// ── 7. Stylized explainer (blueprint) ───────────────────────────────────────
function blueprint(): L {
  const layers: L[] = [
    ...grid("blueprint", "#3b82f6", 80, 0.18),
    text("kicker", "EXPLAINER  /  BLUEPRINT", {
      x: 160,
      y: 110,
      anchorX: 0,
      align: "start",
      fontSize: 18,
      fontWeight: 600,
      letterSpacing: 6,
      fill: "#bfdbfe",
      typewriterFrames: 30,
    }),
    text("headline", "How a reel\ncomes together.", {
      x: 160,
      y: 230,
      anchorX: 0,
      anchorY: 0,
      align: "start",
      fontSize: 68,
      fontWeight: 800,
      lineHeight: 1.08,
      fill: "#e0f2fe",
      from: 8,
    }),
  ];
  const steps = [
    { x: 360, y: 700, label: "01  DIRECTOR", sub: "script + storyboard" },
    { x: 960, y: 700, label: "02  ASSETS", sub: "images + voice" },
    { x: 1560, y: 700, label: "03  RENDER", sub: "ffmpeg → mp4" },
  ];
  steps.forEach((step, index) => {
    const from = 20 + index * 14;
    layers.push(
      rect(`box-${index}`, {
        x: step.x,
        y: step.y,
        width: 420,
        height: 240,
        cornerRadius: 18,
        fill: "rgba(59,130,246,0.06)",
        stroke: "#60a5fa",
        strokeWidth: 2,
        drawFrames: 40,
        from,
      }),
      text(`box-label-${index}`, step.label, {
        x: step.x,
        y: step.y - 20,
        fontSize: 30,
        fontWeight: 700,
        letterSpacing: 3,
        fill: "#dbeafe",
        from: from + 16,
      }),
      text(`box-sub-${index}`, step.sub, {
        x: step.x,
        y: step.y + 34,
        fontSize: 20,
        fontWeight: 500,
        fill: "#93c5fd",
        from: from + 22,
      }),
    );
    if (index < steps.length - 1) {
      const next = steps[index + 1]!;
      layers.push(
        lineSeg(`arrow-${index}`, step.x + 220, step.y, next.x - 220, next.y, {
          stroke: "#93c5fd",
          strokeWidth: 2,
          drawFrames: 20,
          from: from + 26,
        }),
      );
    }
  });
  layers.push(
    text("note", "DETERMINISTIC  ·  SVG  ·  RESVG  ·  FFMPEG", {
      x: W / 2,
      y: 960,
      fontSize: 16,
      fontWeight: 600,
      letterSpacing: 6,
      fill: "#93c5fd",
      from: 70,
    }),
  );
  return scene("blueprint", "#0a1f3a", layers);
}

// ── 8. Product presentation ─────────────────────────────────────────────────
function productHero(): L {
  const layers: L[] = [
    ellipse("glow", {
      x: W * 0.68,
      y: H * 0.52,
      width: 1200,
      height: 900,
      fill: {
        type: "radial",
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        stops: [
          { offset: 0, color: "rgba(255,107,26,0.35)" },
          { offset: 1, color: "rgba(255,107,26,0)" },
        ],
      },
      animations: [anim("scale", [0, 150], [1, 1.1])],
    }),
    rect("device", {
      x: W * 0.68,
      y: H * 0.52,
      width: 440,
      height: 620,
      cornerRadius: 44,
      fill: {
        type: "linear",
        angle: 145,
        stops: [
          { offset: 0, color: "#20242e" },
          { offset: 1, color: "#0c0e13" },
        ],
      },
      stroke: "#3a4150",
      strokeWidth: 2,
      from: 10,
      enter: { type: "slideUp", durationInFrames: 30, easing: "easeOut", distance: 120 },
      animations: [
        anim("rotation", [0, 75, 150], [-3, 2, -3]),
        anim("scale", [0, 75, 150], [1, 1.03, 1]),
      ],
    }),
    rect("screen", {
      x: W * 0.68,
      y: H * 0.52,
      width: 380,
      height: 540,
      cornerRadius: 30,
      fill: {
        type: "linear",
        angle: 180,
        stops: [
          { offset: 0, color: "#ff8a3d" },
          { offset: 1, color: "#7c2d12" },
        ],
      },
      from: 16,
      opacity: 0.9,
    }),
    rect("screen-card", {
      x: W * 0.68,
      y: H * 0.52 - 40,
      width: 300,
      height: 200,
      cornerRadius: 20,
      fill: "rgba(11,12,15,0.55)",
      from: 26,
      enter: { type: "pop", durationInFrames: 24, easing: "easeOutBack", distance: 0 },
    }),
    text("device-title", "QUICK REEL", {
      x: W * 0.68,
      y: H * 0.52 - 60,
      fontSize: 40,
      fontWeight: 800,
      letterSpacing: 3,
      fill: INK,
      from: 30,
    }),
    text("device-sub", "one idea → one MP4", {
      x: W * 0.68,
      y: H * 0.52 - 10,
      fontSize: 20,
      fontWeight: 500,
      fill: "rgba(245,246,248,0.75)",
      from: 34,
    }),
    text("headline", "Ship the\nreel today.", {
      x: 180,
      y: 400,
      anchorX: 0,
      anchorY: 0,
      align: "start",
      fontSize: 92,
      fontWeight: 800,
      lineHeight: 1.02,
      fill: INK,
      from: 6,
      enter: { type: "slideUp", durationInFrames: 26, easing: "easeOut", distance: 60 },
    }),
    text("sub", "AI direction, native motion, deterministic render.", {
      x: 180,
      y: 640,
      anchorX: 0,
      align: "start",
      fontSize: 26,
      fontWeight: 500,
      fill: MUTED,
      from: 20,
      typewriterFrames: 40,
    }),
    rect("cta", {
      x: 180 + 150,
      y: 760,
      width: 300,
      height: 72,
      cornerRadius: 36,
      fill: BRAND,
      from: 30,
      enter: { type: "slideUp", durationInFrames: 20, easing: "easeOutBack", distance: 40 },
    }),
    text("cta-label", "Create a reel", {
      x: 180 + 150,
      y: 760,
      fontSize: 26,
      fontWeight: 700,
      fill: "#0b0c0f",
      from: 36,
    }),
  ];
  return scene("product", "#08090c", layers);
}

const BUILDERS = {
  "cinematic-title": cinematicTitle,
  infographic,
  "card-transitions": cardTransitions,
  "kinetic-typography": kineticType,
  "particles-glow": particlesGlow,
  "animated-charts": charts,
  "stylized-explainer": blueprint,
  "product-presentation": productHero,
} as const;

export type ShowcaseName = keyof typeof BUILDERS;

export const SHOWCASE_NAMES = Object.keys(BUILDERS) as ShowcaseName[];

export function buildScene(name: ShowcaseName): CompositionInput {
  return {
    schemaVersion: 1,
    name,
    width: W,
    height: H,
    fps: FPS,
    background: "#0b0c0f",
    scenes: [BUILDERS[name]() as never],
  } as CompositionInput;
}

/** Repeats one scene to build a longer composition for duration benchmarks. */
export function buildLongform(name: ShowcaseName, seconds: number): CompositionInput {
  const base = buildScene(name);
  const sceneCount = Math.max(1, Math.round((seconds * FPS) / D));
  const template = base.scenes[0]!;
  const scenes = Array.from({ length: sceneCount }, (_, index) => ({
    ...template,
    id: `${template.id}-${index}`,
    transitionIn:
      index === 0
        ? undefined
        : { type: "fade", durationInFrames: 12, direction: "left", easing: "easeInOut" },
  }));
  return { ...base, name: `${name}-${seconds}s`, scenes } as CompositionInput;
}
