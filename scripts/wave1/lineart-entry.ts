// Original Imagineer Labs line-art scene built from the vendored Line Art
// Animation kit (MIT © 2026 JDhruv14): SVG ink primitives, the gait solver,
// springs/motion helpers and the day/night palette.
import {
  el,
  pen,
  shape,
  blot,
  paint,
  limb,
  shoe,
  place,
  inkDefs,
  f,
  pt,
  PEN,
  PAPER,
  type Vec,
} from "../../vendor/wave1/lineart/lib/ink";
import { gait } from "../../vendor/wave1/lineart/lib/gait";
import { spring, pendulum, clamp, ease, wobble } from "../../vendor/wave1/lineart/lib/motion";
import { applyPalette, palette } from "../../vendor/wave1/lineart/lib/daynight";

interface Spec {
  width: number;
  height: number;
  fps: number;
  duration: number;
  title: string;
  subtitle?: string;
  palette?: { paper?: string; ink?: string; accent?: string };
}

const spec = (window as unknown as { __LINEART_SPEC__: Spec }).__LINEART_SPEC__;
const FPS = spec.fps || 30;
const W = 480;
const H = 240;
const GROUND = 202;

const root = document.querySelector("#stage")!;
const svg = el("svg", {
  viewBox: `0 0 ${W} ${H}`,
  preserveAspectRatio: "none",
  role: "img",
  "aria-label": spec.title,
});
root.appendChild(svg);
const { filter, stripes } = inkDefs(svg, "la");
const scene = el("g", { filter }, svg);

// --- background: paper, distant rooftops, kerb, lamp post ------------------
const sky = el("rect", { x: 0, y: 0, width: W, height: H, fill: "var(--paper)" }, scene);
const back = el("g", { opacity: 0.55 }, scene);
pen(back, 0.55).setAttribute(
  "d",
  "M0 126 L28 126 L28 112 L48 112 L48 128 L86 128 L86 100 L104 100 L104 130 L142 130 L142 116 L164 116 L164 132 L206 132 L206 108 L228 108 L228 130",
);
pen(back, 0.55).setAttribute(
  "d",
  "M464 128 L440 128 L440 108 L418 108 L418 130 L380 130 L380 98 L360 98 L360 128 L320 128 L320 114 L300 114 L300 132",
);
pen(scene, 0.9).setAttribute(
  "d",
  `M0 ${GROUND} L${W} ${GROUND} M0 ${GROUND + 9} L${W} ${GROUND + 9}`,
);
pen(scene, 0.55).setAttribute(
  "d",
  Array.from({ length: 16 }, (_, i) => `M${i * 32 + 10} ${GROUND} l0 9`).join(" "),
);
// A little shop front (static line art with warm window)
const shop = el("g", {}, scene);
shape(shop, 0.85).setAttribute("d", `M362 ${GROUND} L362 158 L420 158 L420 ${GROUND}Z`);
shape(shop, 0.85).setAttribute("d", `M355 158 L391 136 L427 158Z`);
shape(shop, 0.7).setAttribute("d", "M377 190 L377 164 L403 164 L403 190Z");
el(
  "path",
  {
    d: "M386 190 L386 164 M394 190 L394 164 M377 177 L403 177",
    stroke: "currentColor",
    "stroke-width": 0.6,
    fill: "none",
  },
  shop,
);
const lamp = el("g", {}, scene);
shape(lamp, 0.9).setAttribute("d", `M110 ${GROUND} L112 78 L116 78 L118 ${GROUND}Z`);
shape(lamp, 0.9).setAttribute("d", "M105 78 L123 78 L120 64 L108 64Z");
pen(lamp, 0.6).setAttribute("d", "M109 71 L119 71 M114 64 L114 57");
el(
  "circle",
  { cx: 114, cy: 84, r: 3, fill: "var(--paper)", stroke: "currentColor", "stroke-width": 0.9 },
  lamp,
);

// --- title ----------------------------------------------------------------
const title = el(
  "text",
  {
    x: 16,
    y: 30,
    "font-family": "Georgia, 'Times New Roman', serif",
    "font-size": 20,
    "font-weight": 700,
    fill: "currentColor",
  },
  scene,
);
title.textContent = spec.title.slice(0, 34);
if (spec.subtitle) {
  const sub = el(
    "text",
    {
      x: 17,
      y: 46,
      "font-family": "Georgia, 'Times New Roman', serif",
      "font-size": 9.5,
      fill: "currentColor",
      opacity: 0.72,
    },
    scene,
  );
  sub.textContent = spec.subtitle.slice(0, 62);
}
pen(scene, 0.7).setAttribute("d", "M16 36 L88 36");

// --- figure (adapted from the kit's walker example) ------------------------
const fig = el("g", {}, scene);
const farArm = limb(fig, 3.6);
const legs = [limb(fig, 4.2), limb(fig, 4.2)];
const shoes = [blot(fig), blot(fig)];
const coat = shape(fig);
const coatSeam = pen(fig, PEN * 0.6);
const scarfTail = paint(fig, "#b3412d", PEN * 0.8);
const head = el(
  "ellipse",
  { rx: 3.6, ry: 4.6, fill: PAPER, stroke: "currentColor", "stroke-width": PEN },
  fig,
);
const hat = blot(fig);
const scarf = paint(fig, "#b3412d", PEN * 0.8);
const nearArm = limb(fig, 3.6);
const caseG = el("g", {}, fig);
const briefcase = paint(caseG, "#6b4a32", PEN * 0.8);
const handle = pen(caseG, PEN * 0.7);

const walk = gait({ kind: "walk" });
const SCALE = 1.05;

// Deterministic, frame-indexable draw: every state is a function of t.
function draw(t: number): void {
  const tau = clamp(0.38 + 0.2 * (t / Math.max(0.1, spec.duration)), 0, 1);
  applyPalette(svg, palette(tau));
  // warm paper base keeps the print look at night too
  sky.setAttribute("fill", "var(--paper)");

  const phase = t / walk.period;
  const x = 22 + walk.speed * SCALE * t;
  place(fig, x, GROUND, 1, SCALE);

  const p = walk.pose(phase, 1);
  const b = p.bob;
  p.feet.forEach((fo, i) => {
    legs[i]!.draw([p.hip, fo.knee, fo.ankle], [0.3, 0.8]);
    shoe(shoes[i]!, fo.ankle, fo.pitch);
  });
  fig.insertBefore(legs[p.front]!.g, coat);
  fig.insertBefore(shoes[p.front]!, coat);

  const kF = p.feet[p.front]!.knee;
  const aF = p.feet[p.front]!.ankle;
  const sh: Vec = [41, 41 + b];
  const hemY = 92;
  const fx = Math.max(kF[0] + 2.4, 46.4);
  coat.setAttribute(
    "d",
    `M${f(sh[0] - 6)} ${f(sh[1] + 1)} Q${f(sh[0] - 1)} ${f(sh[1] - 2.4)} ${f(sh[0] + 5)} ${f(sh[1] + 1)} L${f(fx - 0.6)} ${f(70 + b)} Q${f(fx)} ${f(82 + b * 0.5)} ${f(Math.max(fx, aF[0] - 4))} ${hemY} L${f(30.6)} ${hemY + 1} L${f(33.2)} ${f(70 + b)}Z`,
  );
  coatSeam.setAttribute("d", `M${f(sh[0] + 2.6)} ${f(sh[1] + 4)} L${f(sh[0] + 3.8)} ${f(66 + b)}`);

  const hc: Vec = [42.6, 31.6 + b];
  head.setAttribute("cx", f(hc[0]));
  head.setAttribute("cy", f(hc[1]));
  hat.setAttribute(
    "d",
    `M${f(hc[0] - 6.4)} ${f(hc[1] - 3.6)} L${f(hc[0] + 6.6)} ${f(hc[1] - 3.6)} Q${f(hc[0] + 4.4)} ${f(hc[1] - 5)} ${f(hc[0] + 4)} ${f(hc[1] - 8)} Q${f(hc[0])} ${f(hc[1] - 11)} ${f(hc[0] - 3.8)} ${f(hc[1] - 8)} Q${f(hc[0] - 4.2)} ${f(hc[1] - 5)} ${f(hc[0] - 6.4)} ${f(hc[1] - 3.6)}Z`,
  );
  scarf.setAttribute(
    "d",
    `M${f(hc[0] - 4.6)} ${f(hc[1] + 4.6)} Q${f(hc[0])} ${f(hc[1] + 8.4)} ${f(hc[0] + 4)} ${f(hc[1] + 4.8)} L${f(hc[0] + 4.4)} ${f(hc[1] + 7.6)} Q${f(hc[0])} ${f(hc[1] + 11)} ${f(hc[0] - 4.8)} ${f(hc[1] + 7.4)}Z`,
  );
  const flow = wobble(t, 1.5) * 4 + 3;
  scarfTail.setAttribute(
    "d",
    `M${f(hc[0] - 3.6)} ${f(hc[1] + 6)} Q${f(hc[0] - 6 + flow * 0.4)} ${f(hc[1] + 9)} ${f(hc[0] - 4 + flow)} ${f(hc[1] + 16 + flow * 0.2)} L${f(hc[0] - 1 + flow * 0.9)} ${f(hc[1] + 16.6 + flow * 0.2)} Q${f(hc[0] - 3 + flow * 0.3)} ${f(hc[1] + 10)} ${f(hc[0] - 0.8)} ${f(hc[1] + 7.4)}Z`,
  );

  const legSwing = (p.feet[0]!.ankle[0] - 40) / (walk.stride / 2);
  const farA = (-legSwing * 16 * Math.PI) / 180;
  const nearA = (legSwing * 14 * Math.PI) / 180;
  const shF: Vec = [sh[0] - 1, sh[1] + 2];
  const shN: Vec = [sh[0] + 1.6, sh[1] + 2.4];
  const elbF: Vec = [shF[0] + 17 * Math.sin(farA), shF[1] + 17 * Math.cos(farA)];
  farArm.draw(
    [shF, elbF, [elbF[0] + 16 * Math.sin(farA + 0.25), elbF[1] + 16 * Math.cos(farA + 0.25)]],
    [0.2, 0.5],
  );
  const elb: Vec = [shN[0] + 17 * Math.sin(nearA), shN[1] + 17 * Math.cos(nearA)];
  const hand: Vec = [elb[0] + 16 * Math.sin(nearA + 0.1), elb[1] + 16 * Math.cos(nearA + 0.1)];
  nearArm.draw([shN, elb, hand], [0.2, 0.4]);

  const ca = Math.sin(phase * Math.PI * 4) * 0.06;
  caseG.setAttribute("transform", `rotate(${f(ca * 57.3)} ${pt(hand)})`);
  handle.setAttribute(
    "d",
    `M${f(hand[0] - 2.4)} ${f(hand[1] + 2.4)} Q${pt(hand)} ${f(hand[0] + 2.4)} ${f(hand[1] + 2.4)}`,
  );
  briefcase.setAttribute(
    "d",
    `M${f(hand[0] - 8)} ${f(hand[1] + 2.4)} L${f(hand[0] + 8)} ${f(hand[1] + 2.4)} L${f(hand[0] + 8)} ${f(hand[1] + 13)} L${f(hand[0] - 8)} ${f(hand[1] + 13)}Z`,
  );
}

// Initial frame + sequential frame driver for the browser-renderer.
draw(0);
let lastFrame = 0;
document.addEventListener("imagineer:frame", (ev) => {
  try {
    const frame = (ev as CustomEvent<{ frame: number; seconds: number }>).detail.frame;
    if (frame < lastFrame) {
      lastFrame = 0;
    }
    draw(frame / FPS);
    lastFrame = frame;
    (window as unknown as Record<string, unknown>).__IMAGINEER_FRAME__ = frame;
    (window as unknown as Record<string, unknown>).__IMAGINEER_SECONDS__ = frame / FPS;
  } catch (e) {
    (window as unknown as Record<string, unknown>).__IMAGINEER_ERROR__ = String(
      (e as Error)?.stack || e,
    );
  }
});
// Use a couple of libs that are part of the kit so the runtime is exercised
// deterministically (spring/pendulum imports kept for parity with the kit).
void spring;
void pendulum;
void ease;
void stripes;
(window as unknown as Record<string, unknown>).__IMAGINEER_READY__ = true;
