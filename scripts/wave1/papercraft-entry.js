// Original Imagineer Labs papercraft scene using the vendored Papercraft 2D kit
// (MIT © 2026 Shikhar) and fixed pop-up harness. This file is our adapter, not
// copied example content.
import * as P2 from "papercraft/lib/paperkit-2d.js";
import { createHarness2D } from "papercraft/templates/popup-2d/harness-2d.js";

const spec = window.__PAPERCRAFT_SPEC__ || {};
const W = Number(spec.width) || 1920;
const H = Number(spec.height) || 1080;
const FPS = Number(spec.fps) || 30;
const TITLE = String(spec.title || "Papercraft");
const SUBTITLE = String(spec.subtitle || "");
const PALETTE = spec.palette || {};
const C = {
  ground: PALETTE.ground || "#cfc4a1",
  wash: PALETTE.wash || "#d9c79a",
  washWarm: PALETTE.washWarm || "#e3bf8e",
  ink: PALETTE.ink || "#3a2412",
  leaf: PALETTE.leaf || ["#e0852c", "#c9542b", "#d9a03a"],
  pine: PALETTE.pine || "#62803f",
  trunk: PALETTE.trunk || "#74452a",
  wall: PALETTE.wall || "#f7eedb",
  roof: PALETTE.roof || "#c8513b",
  kraft: PALETTE.kraft || "#c9a77c",
  shadow: PALETTE.shadow || "#6e3010",
};
const D = P2.draw2;

const Hh = createHarness2D({
  ground: C.ground,
  shadow: C.shadow,
  kraft: C.kraft,
  view: { pitch: 40, dist: 70, across: 17 },
  light: [-0.7, 1.1, 0.4],
  play: false,
  size: [W, H],
  subject: [0, 0],
});
const { g } = Hh;

// Printed paper ground: warm washes, tiny fibres and a soft path.
Hh.printGround(({ x, W: GW, GQ, X, Z, washes, drifts }) => {
  washes([C.wash, C.wash, C.wash, C.washWarm, C.washWarm]);
  for (let k = 0; k < 260; k++) {
    const px = X(-Hh.halfAt(0) - 8 + (k / 260) * (Hh.halfAt(0) + 8) * 2);
    const py = Z(Hh.zTop + (((k * 37) % 100) / 100) * (Hh.zBot - Hh.zTop));
    x.strokeStyle = P2.rgba(C.ink, 0.06 + (k % 3) * 0.02);
    x.lineWidth = 0.07 * GQ;
    x.beginPath();
    x.moveTo(px, py);
    x.lineTo(px + ((k % 5) - 2) * 0.18 * GQ, py - 0.2 * GQ);
    x.stroke();
  }
  drifts((px, py) => {
    x.fillStyle = P2.rgba(C.ink, 0.08);
    x.beginPath();
    x.arc(px, py, 0.06 * GQ, 0, Math.PI * 2);
    x.fill();
  });
});

// Original diorama: a sun, layered hills and a title card (each is one cut-paper card).
const sun = P2.drawnPiece(
  (gg, ink) => {
    gg.fillStyle = ink("#f2b23e");
    D.ell(gg, 0, 0.8, 0.6, 0.6);
    gg.fillStyle = ink("#f6c85a");
    D.ell(gg, 0.08, 0.9, 0.36, 0.36);
    gg.fillStyle = ink("#f2b23e", "print");
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      D.rect(gg, Math.cos(a) * 0.82 - 0.035, 0.8 + Math.sin(a) * 0.82 - 0.12, 0.07, 0.24, 0.03);
    }
  },
  { w: 2, h: 2, name: "paper sun" },
);
const hill = (palette) =>
  P2.drawnPiece(
    (gg, ink) => {
      gg.fillStyle = ink(palette[0]);
      D.poly(gg, [
        [-2.2, 0],
        [-1.5, 0.9],
        [-0.7, 0.5],
        [0, 1.15],
        [1.1, 0.45],
        [2.2, 0],
        [2.2, -0.1],
        [-2.2, -0.1],
      ]);
      gg.fillStyle = ink(palette[1], "print");
      D.poly(gg, [
        [-1.9, 0.05],
        [-1.4, 0.55],
        [-0.8, 0.3],
        [-0.3, 0.62],
        [-0.55, 0.12],
      ]);
      D.poly(gg, [
        [0.5, 0.08],
        [0.9, 0.42],
        [1.5, 0.2],
        [1.7, 0.08],
      ]);
    },
    { w: 4.6, h: 1.5, name: "hill" },
  );
const tree = () =>
  P2.drawnPiece(
    (gg, ink) => {
      gg.fillStyle = ink(C.trunk);
      D.rect(gg, -0.11, 0, 0.22, 0.9, 0.06);
      gg.fillStyle = ink(C.pine);
      D.poly(gg, [
        [0, 2.0],
        [-0.65, 0.85],
        [0.65, 0.85],
      ]);
      gg.fillStyle = ink(C.leaf[0]);
      D.poly(gg, [
        [0, 1.55],
        [-0.48, 0.55],
        [0.48, 0.55],
      ]);
      gg.fillStyle = ink(C.leaf[2], "print");
      D.ell(gg, -0.18, 1.25, 0.11, 0.13);
      D.ell(gg, 0.2, 0.95, 0.1, 0.12);
    },
    { w: 1.5, h: 2.2, name: "pine" },
  );
const titleCard = P2.drawnPiece(
  (gg, ink) => {
    gg.fillStyle = ink(C.wall);
    D.rect(gg, -4.5, 0, 9, 3.2, 0.3);
    gg.fillStyle = ink(C.roof);
    D.rect(gg, -4.5, 2.92, 9, 0.3, 0.14);
    // The print canvas is y-up; flip glyphs around their baseline so the card
    // transform that turns the sheet upright also turns the lettering upright.
    gg.fillStyle = ink(C.ink);
    gg.textAlign = "center";
    gg.textBaseline = "alphabetic";
    const titleSize = Math.min(0.85, 7.8 / Math.max(6, TITLE.length * 0.6));
    gg.font = `700 ${titleSize}px Georgia, 'Times New Roman', serif`;
    gg.save();
    gg.translate(0, 1.85);
    gg.scale(1, -1);
    gg.fillText(TITLE.slice(0, 42), 0, 0);
    gg.restore();
    if (SUBTITLE) {
      const subSize = Math.min(0.4, 7.6 / Math.max(10, SUBTITLE.length * 0.3));
      gg.font = `400 ${subSize}px Georgia, 'Times New Roman', serif`;
      gg.fillStyle = ink(P2.shade(C.ink, 0.35));
      gg.save();
      gg.translate(0, 0.95);
      gg.scale(1, -1);
      gg.fillText(SUBTITLE.slice(0, 68), 0, 0);
      gg.restore();
    }
  },
  { w: 9, h: 3.3, name: "title card" },
);
const heroBody = P2.drawnPiece(
  (gg, ink) => {
    gg.fillStyle = ink("#2f6f8a");
    D.rect(gg, -0.36, 0.72, 0.72, 1.18, 0.2);
    gg.fillStyle = ink("#f1d9b8");
    D.ell(gg, 0, 2.18, 0.34, 0.36);
    gg.fillStyle = ink("#9a5a2a", "print");
    D.rect(gg, -0.3, 2.28, 0.6, 0.14, 0.06);
    gg.fillStyle = ink("#2a1608", "print");
    D.ell(gg, -0.11, 2.16, 0.04, 0.05);
    D.ell(gg, 0.11, 2.16, 0.04, 0.05);
    gg.fillStyle = ink("#e8c25a", "print");
    D.ell(gg, 0.04, 1.12, 0.035, 0.035);
    D.ell(gg, 0.04, 1.4, 0.035, 0.035);
    D.ell(gg, 0.04, 1.68, 0.035, 0.035);
  },
  { w: 1.1, h: 2.7, name: "hero" },
);

const placePiece = ([pts, paint], x, z, opts = {}) => Hh.piece(pts, paint, { x, z, ...opts });
placePiece(sun, -6.6, -1.6, { sway: 0.15, sharp: true });
placePiece(hill([C.pine, C.leaf[1]]), -4.2, -3.6, { sway: 0.1 });
placePiece(hill([C.leaf[1], C.leaf[0]]), 4.6, -4.2, { sway: 0.1 });
placePiece(tree(), -7.2, 0.6, { sway: 0.5 });
placePiece(tree(), 7.4, 0.9, { sway: 0.45 });
const hero = placePiece(heroBody, 3.4, 2.8, { sway: 0.2, sharp: true });
Hh.setHero(hero, { parts: [], step: 0.9 });
placePiece(titleCard, -1.6, 0.0, { yaw: 0, sharp: true });

Hh.start();
const api = window.__papercraft;
if (!api || !api.ready) {
  window.__IMAGINEER_ERROR__ = "Papercraft harness did not become ready";
} else {
  api.step(0, FPS);
  let lastFrame = -1;
  document.addEventListener("imagineer:frame", (ev) => {
    try {
      const frame = ev.detail.frame;
      if (frame === 0) {
        api.restart();
        api.step(0, FPS);
      } else if (frame === lastFrame + 1) {
        api.step(1 / FPS, FPS);
      } else {
        api.restart();
        api.step(frame / FPS, FPS);
      }
      lastFrame = frame;
      window.__IMAGINEER_FRAME__ = frame;
      window.__IMAGINEER_SECONDS__ = ev.detail.seconds;
    } catch (e) {
      window.__IMAGINEER_ERROR__ = String((e && e.stack) || e);
    }
  });
  window.__IMAGINEER_READY__ = true;
}
