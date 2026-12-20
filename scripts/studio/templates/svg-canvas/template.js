(function () {
  "use strict";
  var S = window.STUDIO;
  if (!S) return;
  var DEFAULTS = __STUDIO_DEFAULTS__;
  var DEF = DEFAULTS.data || {};
  var DATA = Object.assign({}, DEF, (S.spec && S.spec.data) || {});
  var TITLE =
    (S.spec && typeof S.spec.title === "string" && S.spec.title) ||
    DEFAULTS.title ||
    "Signals in orbit";
  var SUBTITLE =
    (S.spec && typeof S.spec.subtitle === "string" && S.spec.subtitle) || DEFAULTS.subtitle || "";
  var D = Math.max(0.5, Number(S.duration) || 7);
  var W = S.width || 1920;
  var H = S.height || 1080;

  function clean(value, fallback) {
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
  }
  function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }
  function seg(p, a, b) {
    return clamp01((p - a) / (b - a));
  }
  function easeOutCubic(x) {
    return 1 - Math.pow(1 - x, 3);
  }
  function hash(n) {
    var v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return v - Math.floor(v);
  }
  function rgba(hex, a) {
    var r = parseInt(hex.slice(1, 3), 16);
    var g = parseInt(hex.slice(3, 5), 16);
    var b = parseInt(hex.slice(5, 7), 16);
    return "rgba(" + r + "," + g + "," + b + "," + Math.max(0, Math.min(1, a)).toFixed(3) + ")";
  }
  function svgEl(NS, name, attrs, text) {
    var node = document.createElementNS(NS, name);
    for (var key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key))
        node.setAttribute(key, String(attrs[key]));
    }
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function pad2(n) {
    var s = String(Math.round(n * 100));
    if (s.length < 5) s = ("00000" + s).slice(-5);
    return s.slice(0, s.length - 2) + "." + s.slice(s.length - 2);
  }

  var k = Math.min(W / 1920, H / 1080);
  document.documentElement.style.setProperty("--k", String(k));

  // ── Stage DOM ─────────────────────────────────────────────────────────────
  var canvas = document.getElementById("gc-canvas");
  var ctx = canvas.getContext("2d");
  canvas.width = W;
  canvas.height = H;
  var svg = document.getElementById("gc-svg");
  var NS = svg.namespaceURI;

  var kickerEl = document.getElementById("gc-kicker");
  kickerEl.textContent = clean(DATA.kicker, "GENERATIVE STUDY — 01");
  var titleEl = document.getElementById("gc-title");
  titleEl.textContent = TITLE;
  (function fitTitle() {
    var size = 88;
    titleEl.style.fontSize = size + "px";
    while (titleEl.offsetHeight > 236 && size > 46) {
      size -= 3;
      titleEl.style.fontSize = size + "px";
    }
  })();
  var subEl = document.getElementById("gc-sub");
  if (SUBTITLE) {
    subEl.textContent = SUBTITLE;
    var subSize = 27;
    subEl.style.fontSize = subSize + "px";
    while (subEl.offsetHeight > 108 && subSize > 18) {
      subSize -= 1;
      subEl.style.fontSize = subSize + "px";
    }
  } else {
    subEl.style.display = "none";
  }
  var timeEl = document.getElementById("gc-time");
  var progressEl = document.getElementById("gc-progress");
  var footEl = document.getElementById("gc-foot");
  footEl.textContent = clean(DATA.footnote, "IMAGINEER LABS — GENERATIVE SYSTEMS");

  // Stats strip.
  var defStats = Array.isArray(DEF.stats) ? DEF.stats : [];
  var inStats = Array.isArray(DATA.stats) && DATA.stats.length ? DATA.stats : defStats;
  var statsEl = document.getElementById("gc-stats");
  var statRefs = [];
  for (var si = 0; si < Math.min(3, inStats.length); si++) {
    var raw = inStats[si] && typeof inStats[si] === "object" ? inStats[si] : {};
    var def = defStats[si] && typeof defStats[si] === "object" ? defStats[si] : {};
    var item = document.createElement("div");
    item.className = "gc-stat";
    var lab = document.createElement("div");
    lab.className = "gc-stat-label";
    lab.textContent = clean(raw.label, clean(def.label, "METRIC")).slice(0, 26).toUpperCase();
    var val = document.createElement("div");
    val.className = "gc-stat-value";
    var rawVal = raw.value !== undefined ? raw.value : def.value;
    val.textContent = rawVal === undefined || rawVal === null ? "—" : String(rawVal).slice(0, 14);
    item.appendChild(lab);
    item.appendChild(val);
    statsEl.appendChild(item);
    statRefs.push(item);
  }

  // ── Generative geometry ───────────────────────────────────────────────────
  var DESIGN_W = 1920;
  var DESIGN_H = 1080;
  var CX = 1150;
  var CY = 596;
  var ORBITS = [
    {
      rx: 400,
      ry: 152,
      tilt: -0.32,
      color: "#4de1ff",
      count: 42,
      speed: 0.5,
      dir: 1,
      dashed: true,
    },
    {
      rx: 312,
      ry: 120,
      tilt: 0.56,
      color: "#8b6cff",
      count: 30,
      speed: 0.68,
      dir: -1,
      dashed: false,
    },
    {
      rx: 236,
      ry: 92,
      tilt: -0.92,
      color: "#ff7a59",
      count: 22,
      speed: 0.9,
      dir: 1,
      dashed: false,
    },
    {
      rx: 160,
      ry: 64,
      tilt: 0.18,
      color: "#c6ff4a",
      count: 14,
      speed: 1.15,
      dir: -1,
      dashed: false,
    },
  ];
  for (var oi = 0; oi < ORBITS.length; oi++) {
    var orbit = ORBITS[oi];
    orbit.particles = [];
    for (var pi = 0; pi < orbit.count; pi++) {
      orbit.particles.push({
        theta: hash(pi * 7 + oi * 31 + 1) * Math.PI * 2,
        rf: 0.93 + hash(pi * 13 + oi * 17 + 5) * 0.14,
        size: 1.7 + hash(pi * 3 + oi * 11 + 9) * 1.7,
        bright: hash(pi * 5 + oi * 23 + 2) > 0.86,
      });
    }
  }
  function orbitPoint(o, theta) {
    var lx = o.rx * Math.cos(theta);
    var ly = o.ry * Math.sin(theta);
    var ct = Math.cos(o.tilt);
    var st = Math.sin(o.tilt);
    return { x: lx * ct - ly * st, y: lx * st + ly * ct };
  }

  var stars = [];
  for (var st = 0; st < 150; st++) {
    stars.push({
      x: hash(st * 3 + 1) * DESIGN_W,
      y: hash(st * 7 + 2) * DESIGN_H,
      r: 0.6 + hash(st * 11 + 3) * 1.6,
      phase: hash(st * 13 + 4) * Math.PI * 2,
      speed: 0.4 + hash(st * 17 + 5) * 1.2,
      base: 0.16 + hash(st * 19 + 6) * 0.34,
    });
  }

  // ── SVG node labels ───────────────────────────────────────────────────────
  var NODE_SLOTS = [
    { orbit: 0, theta: 2.55, drift: 0.1, phase: 0 },
    { orbit: 0, theta: 0.42, drift: 0.08, phase: 1.7 },
    { orbit: 1, theta: 3.5, drift: 0.1, phase: 3.1 },
    { orbit: 2, theta: 3.9, drift: 0.12, phase: 4.4 },
    { orbit: 1, theta: 0.45, drift: 0.07, phase: 5.2 },
  ];
  var defNodes = Array.isArray(DEF.nodes) ? DEF.nodes : [];
  var inNodes = Array.isArray(DATA.nodes) && DATA.nodes.length ? DATA.nodes : defNodes;
  var nodeRefs = [];
  for (var ni = 0; ni < Math.min(NODE_SLOTS.length, Math.max(1, inNodes.length)); ni++) {
    var slot = NODE_SLOTS[ni];
    var nraw = inNodes[ni] && typeof inNodes[ni] === "object" ? inNodes[ni] : {};
    var ndef = defNodes[ni] && typeof defNodes[ni] === "object" ? defNodes[ni] : {};
    var label = clean(nraw.label, clean(ndef.label, "NODE " + (ni + 1)))
      .toUpperCase()
      .slice(0, 18);
    var sub = clean(nraw.sub, clean(ndef.sub, "0" + (ni + 1) + " / SIGNAL"))
      .toUpperCase()
      .slice(0, 26);
    var orb = ORBITS[slot.orbit];
    var base = orbitPoint(orb, slot.theta);
    var side = base.x >= 0 ? 1 : -1;
    var g = svgEl(NS, "g", { class: "gc-node" });
    var line = svgEl(NS, "line", {
      x1: side * 16,
      y1: 0,
      x2: side * 46,
      y2: -2,
      stroke: orb.color,
      "stroke-width": 1.4,
      "stroke-opacity": 0.62,
    });
    var halo = svgEl(NS, "circle", {
      r: 17,
      fill: "none",
      stroke: orb.color,
      "stroke-width": 1.5,
      "stroke-opacity": 0.55,
    });
    var dot = svgEl(NS, "circle", { r: 6.5, fill: orb.color });
    var labelText = svgEl(
      NS,
      "text",
      { x: side * 58, y: -3, "text-anchor": side > 0 ? "start" : "end", class: "gc-node-label" },
      label,
    );
    var subText = svgEl(
      NS,
      "text",
      { x: side * 58, y: 19, "text-anchor": side > 0 ? "start" : "end", class: "gc-node-sub" },
      sub,
    );
    g.appendChild(line);
    g.appendChild(halo);
    g.appendChild(dot);
    g.appendChild(labelText);
    g.appendChild(subText);
    svg.appendChild(g);
    nodeRefs.push({ g: g, halo: halo, slot: slot, orbit: orb });
  }

  // ── Canvas ────────────────────────────────────────────────────────────────
  function glow(cx, cy, radius, rgb, alpha) {
    var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    g.addColorStop(0, "rgba(" + rgb + "," + alpha + ")");
    g.addColorStop(0.55, "rgba(" + rgb + "," + alpha * 0.34 + ")");
    g.addColorStop(1, "rgba(" + rgb + ",0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawCanvas(t, p) {
    var kk = Math.min(W / DESIGN_W, H / DESIGN_H);
    var ox = (W - DESIGN_W * kk) / 2;
    var oy = (H - DESIGN_H * kk) / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#060a1c";
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(kk, 0, 0, kk, ox, oy);

    // Deep-space glows.
    glow(CX + Math.sin(t * 0.25) * 24, CY + Math.cos(t * 0.2) * 16, 580, "77,225,255", 0.16);
    glow(290, 1020 + Math.sin(t * 0.3) * 14, 480, "139,108,255", 0.13);
    glow(1780, 100 + Math.cos(t * 0.24) * 12, 420, "255,122,89", 0.1);

    // Stars.
    for (var s = 0; s < stars.length; s++) {
      var star = stars[s];
      var sa = star.base * (0.55 + 0.45 * Math.sin(t * star.speed + star.phase));
      if (sa <= 0.01) continue;
      ctx.fillStyle = "rgba(207,227,255," + sa.toFixed(3) + ")";
      ctx.beginPath();
      ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Orbit rings + travelling particles.
    for (var o = 0; o < ORBITS.length; o++) {
      var orb = ORBITS[o];
      var appear = easeOutCubic(seg(p, 0.05 + o * 0.04, 0.24 + o * 0.04));
      if (appear <= 0) continue;
      ctx.save();
      ctx.translate(CX, CY);
      ctx.rotate(orb.tilt);

      ctx.save();
      ctx.strokeStyle = rgba(orb.color, 0.03 + 0.19 * appear);
      ctx.lineWidth = 1.4;
      if (orb.dashed) ctx.setLineDash([3, 12]);
      ctx.beginPath();
      ctx.ellipse(0, 0, orb.rx, orb.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      for (var q = 0; q < orb.particles.length; q++) {
        var pt = orb.particles[q];
        var theta = pt.theta + t * orb.speed * orb.dir;
        var rad = pt.bright ? 2.8 : pt.size;
        for (var trail = 3; trail >= 0; trail--) {
          var ta = theta - orb.dir * trail * 0.075;
          var tx = orb.rx * pt.rf * Math.cos(ta);
          var ty = orb.ry * pt.rf * Math.sin(ta);
          var alpha = (trail === 0 ? 1 : 0.4 * (1 - trail / 4)) * appear;
          ctx.fillStyle = rgba(orb.color, alpha);
          ctx.beginPath();
          ctx.arc(tx, ty, trail === 0 ? rad : rad * (1 - trail * 0.17), 0, Math.PI * 2);
          ctx.fill();
        }
        if (pt.bright) {
          ctx.fillStyle = rgba(orb.color, 0.16 * appear);
          ctx.beginPath();
          ctx.arc(
            orb.rx * pt.rf * Math.cos(theta),
            orb.ry * pt.rf * Math.sin(theta),
            11,
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // Expanding resonance pulses.
    var pulseIn = clamp01(seg(p, 0.04, 0.2));
    for (var pu = 0; pu < 2; pu++) {
      var ph = (((t / 1.8 + pu * 0.5) % 1) + 1) % 1;
      ctx.strokeStyle = rgba(pu === 0 ? "#4de1ff" : "#8b6cff", (1 - ph) * 0.26 * pulseIn);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(CX, CY, 76 + ph * 430, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Wireframe core.
    var coreIn = easeOutCubic(seg(p, 0.0, 0.16));
    glow(CX, CY, 190, "77,225,255", 0.26 * coreIn);
    ctx.save();
    ctx.translate(CX, CY);
    ctx.globalAlpha = coreIn;
    ctx.lineJoin = "round";

    ctx.save();
    ctx.rotate(t * 0.42);
    ctx.strokeStyle = "rgba(244,241,234,0.82)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (var hx = 0; hx < 6; hx++) {
      var ha = (hx * Math.PI) / 3;
      var px = Math.cos(ha) * 64;
      var py = Math.sin(ha) * 64;
      if (hx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = "#4de1ff";
    for (var hd = 0; hd < 6; hd++) {
      var da = (hd * Math.PI) / 3;
      ctx.beginPath();
      ctx.arc(Math.cos(da) * 64, Math.sin(da) * 64, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.save();
    ctx.rotate(-t * 0.72);
    ctx.strokeStyle = "rgba(77,225,255,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (var tr = 0; tr < 3; tr++) {
      var taa = (tr * Math.PI * 2) / 3;
      var qx = Math.cos(taa) * 34;
      var qy = Math.sin(taa) * 34;
      if (tr === 0) ctx.moveTo(qx, qy);
      else ctx.lineTo(qx, qy);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    var pul = 1 + Math.sin(t * 3.1) * 0.12;
    var cg = ctx.createRadialGradient(0, 0, 0, 0, 0, 34 * pul);
    cg.addColorStop(0, "rgba(244,241,234,1)");
    cg.addColorStop(0.35, "rgba(244,241,234,0.85)");
    cg.addColorStop(1, "rgba(244,241,234,0)");
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(0, 0, 34 * pul, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f4f1ea";
    ctx.beginPath();
    ctx.arc(0, 0, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ── Per-frame render ──────────────────────────────────────────────────────
  var kicker = document.querySelector(".gc-kicker");
  var readout = document.querySelector(".gc-readout");

  S.onFrame(function (seconds, progress) {
    var t = Math.max(0, Number(seconds) || 0);
    var p = Math.max(0, Math.min(1, Number(progress) || 0));

    drawCanvas(t, p);

    // Header.
    var eK = easeOutCubic(seg(p, 0, 0.07));
    kicker.style.opacity = String(eK);
    kicker.style.transform = "translateY(" + ((1 - eK) * 14).toFixed(2) + "px)";
    var eT = easeOutCubic(seg(p, 0.03, 0.15));
    titleEl.style.opacity = String(eT);
    titleEl.style.transform = "translateY(" + ((1 - eT) * 30).toFixed(2) + "px)";
    var eS = easeOutCubic(seg(p, 0.09, 0.2));
    if (SUBTITLE) {
      subEl.style.opacity = String(eS);
      subEl.style.transform = "translateY(" + ((1 - eS) * 18).toFixed(2) + "px)";
    }

    // Readout.
    var eR = easeOutCubic(seg(p, 0.02, 0.1));
    readout.style.opacity = String(eR);
    timeEl.textContent = "T+ " + pad2(Math.min(t, D)) + " / " + pad2(D);

    // SVG nodes drift around their base positions and pop in one at a time.
    for (var n = 0; n < nodeRefs.length; n++) {
      var ref = nodeRefs[n];
      var ne = easeOutCubic(seg(p, 0.16 + n * 0.08, 0.3 + n * 0.08));
      var theta = ref.slot.theta + Math.sin(t * 0.32 + ref.slot.phase) * ref.slot.drift;
      var pos = orbitPoint(ref.orbit, theta);
      ref.g.setAttribute(
        "transform",
        "translate(" + (CX + pos.x).toFixed(2) + " " + (CY + pos.y).toFixed(2) + ")",
      );
      ref.g.style.opacity = String(ne);
      var breathe = 0.5 + 0.5 * Math.sin(t * 2.2 + n);
      ref.halo.setAttribute("r", (17 + breathe * 5).toFixed(2));
      ref.halo.setAttribute("stroke-opacity", (0.25 + breathe * 0.5).toFixed(3));
    }

    // Stats + footnote.
    for (var s = 0; s < statRefs.length; s++) {
      var se = easeOutCubic(seg(p, 0.4 + s * 0.06, 0.56 + s * 0.06));
      statRefs[s].style.opacity = String(se);
      statRefs[s].style.transform = "translateY(" + ((1 - se) * 16).toFixed(2) + "px)";
    }
    var eF = easeOutCubic(seg(p, 0.5, 0.64));
    footEl.style.opacity = String(eF);

    // Progress rail.
    progressEl.style.width = (p * 100).toFixed(2) + "%";
  });
})();
