(function () {
  "use strict";
  var S = window.STUDIO;
  if (!S) return;
  var DEFAULTS = __STUDIO_DEFAULTS__;
  var DATA = Object.assign({}, DEFAULTS.data || {}, (S.spec && S.spec.data) || {});
  var TITLE =
    (S.spec && typeof S.spec.title === "string" && S.spec.title) ||
    DEFAULTS.title ||
    "Big ideas, drawn simply";
  var SUBTITLE =
    (S.spec && typeof S.spec.subtitle === "string" && S.spec.subtitle) || DEFAULTS.subtitle || "";

  function str(value, fallback) {
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
  }

  var cardTitle = str(DATA.cardTitle, "Start with the why");
  var cardText = str(DATA.cardText, "One idea, told clearly, is easier to remember.");
  var label = str(DATA.label, "THE BIG IDEA");
  var steps = [];
  if (Array.isArray(DATA.steps)) {
    for (var si = 0; si < DATA.steps.length && steps.length < 3; si++) {
      if (typeof DATA.steps[si] === "string" && DATA.steps[si].trim())
        steps.push(DATA.steps[si].trim());
    }
  }
  if (!steps.length) steps = ["Ask", "Sketch", "Share"];

  var canvas = document.getElementById("sf-scene");
  var ctx = canvas.getContext("2d");
  var W = S.width || 1920;
  var H = S.height || 1080;
  canvas.width = W;
  canvas.height = H;

  var FONT = '"Avenir Next", "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  var INK = "#1d2340";
  var CORAL = "#ff5d47";
  var TEAL = "#12a594";
  var YELLOW = "#ffc84a";
  var BLUE = "#3e6bff";
  var BG = "#fff6e9";
  var FLOOR = "#f4e2cc";
  var FLOOR_EDGE = "#e8d1b3";
  var STEP_COLORS = [TEAL, CORAL, BLUE];

  var DESIGN_W = 1920;
  var DESIGN_H = 1080;
  var FLOOR_Y = 884;

  function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }
  function seg(p, a, b) {
    return clamp01((p - a) / (b - a));
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function easeOutCubic(x) {
    return 1 - Math.pow(1 - x, 3);
  }
  function easeInOutCubic(x) {
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
  function easeOutBack(x) {
    var c1 = 1.70158;
    var c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  function hash(n) {
    var v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return v - Math.floor(v);
  }

  function roundRect(x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function setFont(weight, size) {
    ctx.font = weight + " " + size + "px " + FONT;
  }

  // Greedy word wrap; returns { size, lines }. Shrinks the font down to minSize
  // so long AI-authored titles and card copy still fit their boxes.
  function layoutText(text, maxWidth, maxLines, weight, maxSize, minSize, lineHeightRatio) {
    var clean = String(text).replace(/\s+/g, " ").trim();
    var size = maxSize;
    for (; size >= minSize; size -= 2) {
      setFont(weight, size);
      var words = clean.split(" ");
      var lines = [];
      var line = "";
      var ok = true;
      for (var i = 0; i < words.length; i++) {
        var test = line ? line + " " + words[i] : words[i];
        if (ctx.measureText(test).width <= maxWidth || !line) {
          line = test;
        } else {
          lines.push(line);
          line = words[i];
          if (ctx.measureText(line).width > maxWidth) {
            ok = false;
            break;
          }
        }
      }
      if (line) lines.push(line);
      if (!ok || lines.length > maxLines) continue;
      return { size: size, lines: lines, lineHeight: Math.round(size * (lineHeightRatio || 1.12)) };
    }
    // Last resort: trim to the requested line count at the minimum size.
    setFont(weight, minSize);
    var trimmed = [];
    var words2 = clean.split(" ");
    var line2 = "";
    for (var j = 0; j < words2.length && trimmed.length < maxLines; j++) {
      var test2 = line2 ? line2 + " " + words2[j] : words2[j];
      if (ctx.measureText(test2).width <= maxWidth || !line2) line2 = test2;
      else {
        trimmed.push(line2);
        line2 = words2[j];
      }
    }
    if (line2 && trimmed.length < maxLines) trimmed.push(line2);
    return {
      size: minSize,
      lines: trimmed,
      lineHeight: Math.round(minSize * (lineHeightRatio || 1.12)),
    };
  }

  function spacedWidth(text, spacing) {
    var width = 0;
    for (var i = 0; i < text.length; i++)
      width += ctx.measureText(text.charAt(i)).width + (i < text.length - 1 ? spacing : 0);
    return width;
  }
  function spacedText(text, x, y, spacing) {
    var cx = x;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      ctx.fillText(ch, cx, y);
      cx += ctx.measureText(ch).width + spacing;
    }
  }

  // ── Cached layouts (computed once, rendered every frame) ────────────────
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  var titleLayout = layoutText(TITLE, 850, 2, "800", 84, 54, 1.08);
  var subLayout = layoutText(SUBTITLE, 830, 2, "600", 32, 22, 1.35);
  var cardTitleLayout = layoutText(cardTitle, 470, 2, "800", 50, 34, 1.12);
  var cardBodyLayout = layoutText(cardText, 640, 3, "500", 28, 20, 1.36);
  var kicker = "STUDIO NOTES";
  var stepFontSize = 22;

  function stepPillWidth(text) {
    setFont("800", stepFontSize);
    return spacedWidth(text, 2) + 46;
  }
  var stepPills = [];
  var stepX = 1068;
  var stepY = 580;
  (function () {
    var gap = 14;
    var widths = [];
    var total = 0;
    for (var i = 0; i < steps.length; i++) {
      widths.push(stepPillWidth(i + 1 + "  " + steps[i].toUpperCase().slice(0, 14)));
      total += widths[i];
    }
    total += gap * (steps.length - 1);
    if (total > 664) {
      stepFontSize = 18;
      widths = [];
      total = 0;
      for (var k = 0; k < steps.length; k++) {
        widths.push(stepPillWidth(k + 1 + "  " + steps[k].toUpperCase().slice(0, 14)));
        total += widths[k];
      }
      gap = 10;
      total += gap * (steps.length - 1);
    }
    var x = stepX + Math.max(0, (664 - total) / 2);
    for (var j = 0; j < steps.length; j++) {
      stepPills.push({
        x: x,
        width: widths[j],
        text: j + 1 + "  " + steps[j].toUpperCase().slice(0, 14),
      });
      x += widths[j] + gap;
    }
  })();

  var dots = [];
  (function () {
    var i = 0;
    for (var gy = 30; gy < DESIGN_H; gy += 58) {
      for (var gx = 24; gx < DESIGN_W; gx += 58) {
        dots.push({
          x: gx + (hash(i + 1) - 0.5) * 16,
          y: gy + (hash(i + 91) - 0.5) * 16,
          r: 1.1 + hash(i + 17) * 1.7,
          a: 0.05 + hash(i + 37) * 0.06,
        });
        i++;
      }
    }
  })();

  var sparkles = [
    { x: 986, y: 150, r: 20, c: CORAL, at: 0.32, seed: 1.3 },
    { x: 1806, y: 112, r: 14, c: YELLOW, at: 0.36, seed: 2.1 },
    { x: 1852, y: 420, r: 18, c: TEAL, at: 0.4, seed: 3.4 },
    { x: 982, y: 694, r: 16, c: YELLOW, at: 0.34, seed: 4.2 },
    { x: 1330, y: 122, r: 12, c: BLUE, at: 0.44, seed: 5.8 },
    { x: 1624, y: 712, r: 14, c: CORAL, at: 0.38, seed: 6.6 },
    { x: 884, y: 300, r: 12, c: TEAL, at: 0.46, seed: 7.9 },
  ];

  function drawStar(x, y, r, rot, color, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (var i = 0; i < 8; i++) {
      var a = rot + (i * Math.PI) / 4;
      var rad = i % 2 === 0 ? r : r * 0.34;
      var px = x + Math.cos(a) * rad;
      var py = y + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawBackground(t) {
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

    // Large soft colour blobs drifting slowly.
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = "#cdede6";
    ctx.beginPath();
    ctx.arc(1620 + Math.sin(t * 0.45) * 26, 150 + Math.cos(t * 0.35) * 18, 310, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = "#ffe0cb";
    ctx.beginPath();
    ctx.arc(130 + Math.sin(t * 0.3 + 1) * 22, 990 + Math.cos(t * 0.4) * 16, 250, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = "#fff2c9";
    ctx.beginPath();
    ctx.arc(1500, 760 + Math.sin(t * 0.5) * 14, 170, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = INK;
    for (var i = 0; i < dots.length; i++) {
      var d = dots[i];
      ctx.globalAlpha = d.a;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Floor band + horizon line.
    ctx.fillStyle = FLOOR;
    ctx.fillRect(0, FLOOR_Y, DESIGN_W, DESIGN_H - FLOOR_Y);
    ctx.fillStyle = FLOOR_EDGE;
    ctx.fillRect(0, FLOOR_Y, DESIGN_W, 4);
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = "#ecd9bd";
    for (var k = 0; k < 12; k++) {
      var lx = k * 190 - 60;
      roundRect(lx, FLOOR_Y + 58 + (k % 2) * 26, 96, 6, 3);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawHeader(p) {
    var inText = easeOutCubic(seg(p, 0.01, 0.12));
    var inSub = easeOutCubic(seg(p, 0.05, 0.17));

    // Kicker.
    ctx.save();
    ctx.globalAlpha = easeOutCubic(seg(p, 0.0, 0.07));
    ctx.fillStyle = CORAL;
    roundRect(112, 96, 18, 18, 5);
    ctx.fill();
    setFont("800", 22);
    ctx.fillStyle = INK;
    spacedText(kicker, 146, 94, 3.4);
    ctx.globalAlpha = ctx.globalAlpha * 0.62;
    setFont("700", 22);
    spacedText("— 01", 146 + spacedWidth(kicker, 3.4) * 0.999 + 14, 94, 2);
    ctx.restore();

    // Headline.
    ctx.save();
    ctx.globalAlpha = inText;
    ctx.fillStyle = INK;
    setFont("800", titleLayout.size);
    for (var i = 0; i < titleLayout.lines.length; i++) {
      ctx.fillText(titleLayout.lines[i], 112, 142 + i * titleLayout.lineHeight + (1 - inText) * 34);
    }
    ctx.restore();

    // Subtitle.
    var subTop = 142 + titleLayout.lines.length * titleLayout.lineHeight + 14;
    ctx.save();
    ctx.globalAlpha = inSub * 0.74;
    ctx.fillStyle = INK;
    setFont("600", subLayout.size);
    for (var j = 0; j < subLayout.lines.length; j++) {
      ctx.fillText(subLayout.lines[j], 114, subTop + j * subLayout.lineHeight + (1 - inSub) * 22);
    }
    ctx.restore();

    // Coral underline.
    var underY = subTop + subLayout.lines.length * subLayout.lineHeight + 20;
    var underW = 132 * easeOutCubic(seg(p, 0.1, 0.25));
    if (underW > 1) {
      ctx.fillStyle = CORAL;
      roundRect(114, underY, underW, 10, 5);
      ctx.fill();
      ctx.fillStyle = YELLOW;
      roundRect(114 + underW + 12, underY, Math.max(0, underW * 0.3), 10, 5);
      ctx.fill();
    }
  }

  function limb(sx, sy, hx, hy, l1, l2, flip) {
    var dx = hx - sx;
    var dy = hy - sy;
    var dist = Math.sqrt(dx * dx + dy * dy) || 0.001;
    var maxLen = (l1 + l2) * 0.999;
    if (dist > maxLen) {
      hx = sx + (dx / dist) * maxLen;
      hy = sy + (dy / dist) * maxLen;
      dx = hx - sx;
      dy = hy - sy;
      dist = maxLen;
    }
    var a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    var h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    var mx = sx + (dx * a) / dist;
    var my = sy + (dy * a) / dist;
    return {
      ex: mx + (-dy / dist) * h * flip,
      ey: my + (dx / dist) * h * flip,
      hx: hx,
      hy: hy,
    };
  }

  function strokeLimb(points, width) {
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (var i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
  }

  function drawFigure(t, p) {
    var walk = seg(p, 0.01, 0.2);
    var walkAmt = 1 - seg(p, 0.18, 0.235);
    var x = lerp(-150, 566, easeOutCubic(walk));
    var phase = t * 8.6;
    var hop = Math.abs(Math.sin(phase)) * 7 * walkAmt;
    var bob = Math.sin(t * 2.1) * 3 * (1 - walkAmt);
    var hipY = FLOOR_Y - 150 + hop + bob * 0.4;
    var shoulderY = hipY - 128;
    var headR = 58;
    var headCY = shoulderY - headR - 10 + bob * 0.6;
    var pointT = easeOutCubic(seg(p, 0.23, 0.33));
    var settle = easeInOutCubic(seg(p, 0.22, 0.34));

    // Ground shadow.
    ctx.save();
    ctx.fillStyle = "rgba(29,35,64,0.14)";
    ctx.beginPath();
    ctx.ellipse(x + 6, FLOOR_Y + 12, 96 - walkAmt * 14, 15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Feet start off-screen with the figure.
    if (x < -130) return;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Legs.
    for (var side = -1; side <= 1; side += 2) {
      var ph = phase + (side === -1 ? 0 : Math.PI);
      var standX = x + side * 30;
      var footX = lerp(standX, x + Math.sin(ph) * 50, walkAmt);
      var lift = Math.max(0, Math.cos(ph)) * 34 * walkAmt;
      var footY = FLOOR_Y - lift;
      var hipX = x + side * 15;
      var legDx = footX - hipX;
      var legDy = footY - hipY;
      var legDist = Math.sqrt(legDx * legDx + legDy * legDy) || 1;
      var legLen = 150;
      var half = legLen / 2;
      var bend =
        legDist < legLen * 0.995
          ? Math.sqrt(Math.max(0, half * half - (legDist / 2) * (legDist / 2)))
          : 0;
      var kneeX = (hipX + footX) / 2 + bend * 0.86 + 6;
      var kneeY = (hipY + footY) / 2 + bend * 0.16;
      ctx.strokeStyle = INK;
      strokeLimb([hipX, hipY, kneeX, kneeY, footX, footY], 17);
      // Shoe.
      strokeLimb([footX, footY - 2, footX + 26, footY - 2], 19);
      ctx.fillStyle = CORAL;
      ctx.beginPath();
      ctx.arc(footX + 2, footY - 2, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Torso.
    ctx.strokeStyle = INK;
    strokeLimb([x, shoulderY, x, hipY], 19);

    // Back arm (swings opposite to the legs).
    var phaseL = phase + Math.PI;
    var leftHand = {
      x: lerp(x - 22, x - 22 - Math.sin(phaseL) * 44, walkAmt),
      y: shoulderY + 98 + Math.cos(phaseL) * 8 * walkAmt + bob * 0.8,
    };
    var armL = limb(x - 20, shoulderY + 8, leftHand.x, leftHand.y, 60, 60, 1);
    strokeLimb([x - 20, shoulderY + 8, armL.ex, armL.ey, armL.hx, armL.hy], 15);

    // Front arm: swings while walking, then points at the idea card.
    var walkHandX = lerp(x + 22, x + 22 + Math.sin(phase) * 44, walkAmt);
    var walkHandY = shoulderY + 98 + Math.cos(phase) * 8 * walkAmt + bob * 0.8;
    var pointHandX = x + 214;
    var pointHandY = shoulderY - 16 + Math.sin(t * 2.4) * 5;
    var handX = lerp(walkHandX, pointHandX, pointT);
    var handY = lerp(walkHandY, pointHandY, pointT);
    var armR = limb(x + 20, shoulderY + 8, handX, handY, 62, 62, 1);
    strokeLimb([x + 20, shoulderY + 8, armR.ex, armR.ey, armR.hx, armR.hy], 16);
    // Hand.
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(armR.hx, armR.hy, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Head (turn slightly toward the card when pointing).
    var look = pointT;
    ctx.save();
    ctx.translate(x + look * 10, headCY);
    ctx.rotate(look * 0.065 + Math.sin(t * 1.7) * 0.012 * (1 - walkAmt));
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.arc(0, 0, headR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Hair tuft.
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(-14, -headR + 3);
    ctx.quadraticCurveTo(-2, -headR - 22, 16, -headR - 2);
    ctx.stroke();

    // Eyes look toward the card once the figure notices it.
    var eyeShift = look * 7;
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(-20 + eyeShift, -8, 6.5, 0, Math.PI * 2);
    ctx.arc(20 + eyeShift, -8, 6.5, 0, Math.PI * 2);
    ctx.fill();
    // Eyebrows.
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-28 + eyeShift, -24);
    ctx.lineTo(-13 + eyeShift, -27);
    ctx.moveTo(13 + eyeShift, -27);
    ctx.lineTo(28 + eyeShift, -24);
    ctx.stroke();
    // Smile.
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-17 + look * 4, 17);
    ctx.quadraticCurveTo(0 + look * 4, 17 + 12 + look * 4, 17 + look * 4, 17);
    ctx.stroke();
    // Cheeks.
    ctx.fillStyle = "rgba(255,125,105,0.5)";
    ctx.beginPath();
    ctx.arc(-36 + eyeShift, 10, 9, 0, Math.PI * 2);
    ctx.arc(36 + eyeShift, 10, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // A small coral scarf for a pop of colour.
    ctx.save();
    ctx.strokeStyle = CORAL;
    ctx.lineWidth = 13;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x - 26 + look * 4, shoulderY + 6);
    ctx.quadraticCurveTo(x + 4, shoulderY + 18, x + 32 + look * 8, shoulderY + 4);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 26 + look * 8, shoulderY + 8);
    ctx.quadraticCurveTo(
      x + 44,
      shoulderY + 30 + Math.sin(t * 3.2) * 8 * settle,
      x + 34 + Math.sin(t * 2.6) * 6 * settle,
      shoulderY + 58,
    );
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }

  function drawBulb(cx, cy, r, glow) {
    ctx.save();
    ctx.fillStyle = YELLOW;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Rays pulse around the badge.
    ctx.strokeStyle = CORAL;
    ctx.lineWidth = 6;
    ctx.lineCap = "round";
    for (var i = 0; i < 8; i++) {
      var a = (i / 8) * Math.PI * 2 + 0.2;
      ctx.globalAlpha = 0.35 + glow * 0.55;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r + 11), cy + Math.sin(a) * (r + 11));
      ctx.lineTo(
        cx + Math.cos(a) * (r + 11 + 9 + glow * 5),
        cy + Math.sin(a) * (r + 11 + 9 + glow * 5),
      );
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Bulb.
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(cx, cy - 7, 19, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    roundRect(cx - 9, cy + 10, 18, 12, 4);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 7, cy + 26);
    ctx.lineTo(cx + 7, cy + 26);
    ctx.stroke();
    ctx.restore();
  }

  function drawCard(t, p) {
    var enter = seg(p, 0.23, 0.35);
    if (enter <= 0) return;
    var pop = easeOutBack(enter);
    var alpha = clamp01(enter * 2.2);
    var cx = 1400;
    var cy = 420;
    var floatY = Math.sin(t * 1.15 + 0.6) * 6 * enter;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy + floatY + (1 - easeOutCubic(enter)) * 44);
    ctx.rotate(lerp(-0.035, 0, easeOutCubic(enter)) + Math.sin(t * 0.8) * 0.004);
    ctx.scale(0.88 + 0.12 * pop, 0.88 + 0.12 * pop);
    ctx.translate(-cx, -cy);

    // Shadow + card.
    ctx.fillStyle = "rgba(29,35,64,0.13)";
    roundRect(1024 + 10, 174 + 14, 760, 500, 38);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    roundRect(1024, 174, 760, 500, 38);
    ctx.fill();
    ctx.stroke();

    // Label pill.
    var labelText = (label || "THE BIG IDEA").toUpperCase().slice(0, 28);
    ctx.font = "800 20px " + FONT;
    var labelW = spacedWidth(labelText, 2.4) + 38;
    ctx.fillStyle = CORAL;
    roundRect(1068, 208, labelW, 40, 20);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    spacedText(labelText, 1068 + 19, 229, 2.4);
    ctx.textBaseline = "top";

    // Bulb badge.
    drawBulb(1692, 296, 58, 0.5 + 0.5 * Math.sin(t * 3.2));

    // Card title.
    var cIn = easeOutCubic(seg(p, 0.26, 0.36));
    ctx.save();
    ctx.globalAlpha = alpha * cIn;
    ctx.fillStyle = INK;
    ctx.font = "800 " + cardTitleLayout.size + "px " + FONT;
    for (var i = 0; i < cardTitleLayout.lines.length; i++) {
      ctx.fillText(
        cardTitleLayout.lines[i],
        1068,
        286 + i * cardTitleLayout.lineHeight + (1 - cIn) * 18,
      );
    }
    ctx.restore();

    // Card body.
    var bIn = easeOutCubic(seg(p, 0.3, 0.4));
    ctx.save();
    ctx.globalAlpha = alpha * bIn * 0.72;
    ctx.fillStyle = INK;
    ctx.font = "500 " + cardBodyLayout.size + "px " + FONT;
    var bodyTop = 286 + cardTitleLayout.lines.length * cardTitleLayout.lineHeight + 14;
    if (bodyTop > 528) bodyTop = 528;
    for (var j = 0; j < cardBodyLayout.lines.length; j++) {
      ctx.fillText(
        cardBodyLayout.lines[j],
        1068,
        bodyTop + j * cardBodyLayout.lineHeight + (1 - bIn) * 14,
      );
    }
    ctx.restore();

    // Step pills.
    for (var k = 0; k < stepPills.length; k++) {
      var pill = stepPills[k];
      var e = seg(p, 0.32 + k * 0.06, 0.46 + k * 0.06);
      if (e <= 0) continue;
      ctx.save();
      ctx.globalAlpha = alpha * clamp01(e * 1.8);
      ctx.translate(pill.x, stepY + 27 + (1 - easeOutBack(e)) * 26);
      ctx.fillStyle = STEP_COLORS[k % STEP_COLORS.length];
      roundRect(0, -27, pill.width, 54, 27);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 " + stepFontSize + "px " + FONT;
      ctx.textBaseline = "middle";
      spacedText(pill.text, 23, 1, 2);
      ctx.textBaseline = "top";
      ctx.restore();
    }

    ctx.restore();
  }

  function drawSparkles(p, t) {
    for (var i = 0; i < sparkles.length; i++) {
      var sp = sparkles[i];
      var e = seg(p, sp.at, sp.at + 0.1);
      if (e <= 0) continue;
      var pop = easeOutBack(e);
      var twinkle = 0.62 + 0.38 * Math.sin(t * 4.2 + sp.seed * 2.1);
      drawStar(sp.x, sp.y, sp.r * pop * twinkle, t * 0.5 + sp.seed, sp.c, clamp01(e * 1.5));
    }
  }

  function draw(t, p) {
    var k = Math.min(W / DESIGN_W, H / DESIGN_H);
    var ox = (W - DESIGN_W * k) / 2;
    var oy = (H - DESIGN_H * k) / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(k, 0, 0, k, ox, oy);
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    drawBackground(t);
    drawHeader(p);
    drawSparkles(p, t);
    drawFigure(t, p);
    drawCard(t, p);
  }

  S.onFrame(function (seconds, progress) {
    var t = Math.max(0, Number(seconds) || 0);
    var p = Math.max(0, Math.min(1, Number(progress) || 0));
    draw(t, p);
  });
})();
