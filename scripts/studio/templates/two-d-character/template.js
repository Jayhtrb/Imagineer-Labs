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
    "Meet your new idea";
  var SUBTITLE =
    (S.spec && typeof S.spec.subtitle === "string" && S.spec.subtitle) || DEFAULTS.subtitle || "";

  var W = S.width || 1920;
  var H = S.height || 1080;
  var canvas = document.getElementById("cd-scene");
  var ctx = canvas.getContext("2d");
  canvas.width = W;
  canvas.height = H;

  var FONT = '"Avenir Next", "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  var INK = "#1f2430";
  var CORAL = "#ff7a59";
  var CORAL_DEEP = "#f2603f";
  var TEAL = "#17a398";
  var YELLOW = "#ffc94a";
  var BLUE = "#3b6cff";
  var BLUE_LIGHT = "#6e92ff";
  var NAVY = "#2a3350";
  var SKIN = "#ffd2a6";
  var SKIN_SHADE = "#f3b489";
  var HAIR = "#23293a";
  var CREAM = "#fff9ef";
  var BG = "#fff1e3";
  var BAR_COLORS = [CORAL, TEAL, BLUE, YELLOW];

  var DESIGN_W = 1920;
  var DESIGN_H = 1080;
  var BASE_X = 570;

  function clean(value, fallback) {
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
  }
  function num(value, fallback) {
    var n = Number(value);
    return isFinite(n) ? n : fallback;
  }
  function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }
  function seg(p, a, b) {
    return clamp01((p - a) / (b - a));
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function smooth(p, a, b) {
    var x = clamp01((p - a) / (b - a));
    return x * x * (3 - 2 * x);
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
    var rr = Math.max(0, Math.min(r, w / 2, h / 2));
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
  function formatNumber(value, decimals) {
    if (!isFinite(value)) value = 0;
    var neg = value < 0;
    var fixed = Math.abs(value).toFixed(decimals);
    var parts = fixed.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "-" : "") + parts.join(".");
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
  function layoutText(text, maxWidth, maxLines, weight, maxSize, minSize, lineHeightRatio) {
    var value = String(text).replace(/\s+/g, " ").trim();
    var size = maxSize;
    for (; size >= minSize; size -= 2) {
      setFont(weight, size);
      var words = value.split(" ");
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
    setFont(weight, minSize);
    return {
      size: minSize,
      lines: [value],
      lineHeight: Math.round(minSize * (lineHeightRatio || 1.12)),
    };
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

  // ── Content (defensive defaults) ──────────────────────────────────────────
  var kicker = clean(DATA.kicker, "STUDIO PRESENTS");
  var bubbleText = clean(DATA.bubble, "Hi! Let me show you.");
  var screenTitle = clean(DATA.screenTitle, "Good ideas, clearly shown.");
  var statRaw = DATA.stat && typeof DATA.stat === "object" ? DATA.stat : {};
  var statValue = Math.max(0, num(statRaw.value, 92));
  var statSuffix = typeof statRaw.suffix === "string" ? statRaw.suffix : "%";
  var statLabel = clean(statRaw.label, "on track");
  var statDecimals = Math.abs(statValue - Math.round(statValue)) > 0.001 ? 1 : 0;
  var barsRaw =
    Array.isArray(DATA.bars) && DATA.bars.length ? DATA.bars.slice(0, 4) : [58, 76, 46, 88];
  var bars = [];
  for (var bi = 0; bi < 4; bi++) bars.push(Math.max(0, num(barsRaw[bi], 0)));
  var barMax = 1;
  for (var bj = 0; bj < bars.length; bj++) if (bars[bj] > barMax) barMax = bars[bj];
  function niceCeil(value) {
    if (!(value > 0)) return 1;
    var mag = Math.pow(10, Math.floor(Math.log(value) / Math.LN10));
    var n = value / mag;
    var f = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return f * mag;
  }
  var barNice = niceCeil(barMax);

  // ── Layout (computed once) ────────────────────────────────────────────────
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  var titleTop = 110;
  var titleLayout = layoutText(TITLE, 860, 2, "800", 74, 42, 1.06);
  var subTop = titleTop + titleLayout.lines.length * titleLayout.lineHeight + 10;
  var subLayout = SUBTITLE ? layoutText(SUBTITLE, 800, 2, "600", 32, 22, 1.34) : null;
  var headerEnd = subLayout ? subTop + subLayout.lines.length * subLayout.lineHeight : subTop;
  var bubbleLayout = layoutText(bubbleText, 380, 2, "700", 30, 20, 1.24);
  setFont("700", bubbleLayout.size);
  var bubbleTextW = 0;
  for (var bl = 0; bl < bubbleLayout.lines.length; bl++) {
    bubbleTextW = Math.max(bubbleTextW, ctx.measureText(bubbleLayout.lines[bl]).width);
  }
  var bubbleW = Math.min(460, Math.max(244, Math.ceil(bubbleTextW) + 76));
  var bubbleH = bubbleLayout.lines.length * bubbleLayout.lineHeight + 36;
  var bubbleX = 238;
  var bubbleY = Math.max(292, Math.min(340, headerEnd + 22));
  var screenTitleLayout = layoutText(screenTitle, 660, 2, "800", 38, 26, 1.2);

  var dots = [];
  (function () {
    var i = 0;
    for (var gy = 26; gy < DESIGN_H; gy += 58) {
      for (var gx = 22; gx < DESIGN_W; gx += 58) {
        dots.push({
          x: gx + (hash(i + 1) - 0.5) * 16,
          y: gy + (hash(i + 91) - 0.5) * 16,
          r: 1.1 + hash(i + 17) * 1.7,
          a: 0.045 + hash(i + 37) * 0.055,
        });
        i++;
      }
    }
  })();

  var confetti = [];
  (function () {
    var palette = [CORAL, TEAL, YELLOW, BLUE];
    for (var i = 0; i < 16; i++) {
      confetti.push({
        angle: -Math.PI / 2 + (hash(i + 3) - 0.5) * 2.3,
        speed: 380 + hash(i + 23) * 430,
        size: 9 + hash(i + 43) * 9,
        color: palette[i % palette.length],
        spin: (hash(i + 63) - 0.5) * 9,
        shape: i % 3,
        delay: hash(i + 83) * 0.16,
        x0: 650 + (hash(i + 103) - 0.5) * 120,
        y0: 500 + (hash(i + 123) - 0.5) * 60,
      });
    }
  })();

  // ── Background ────────────────────────────────────────────────────────────
  function drawBackground(t) {
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    var g = ctx.createLinearGradient(0, 0, 0, DESIGN_H);
    g.addColorStop(0, "#fff4e8");
    g.addColorStop(1, "#ffe2c8");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = "#ffd0bd";
    ctx.beginPath();
    ctx.arc(1680 + Math.sin(t * 0.35) * 24, 130 + Math.cos(t * 0.3) * 16, 300, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#c7ece5";
    ctx.beginPath();
    ctx.arc(80 + Math.sin(t * 0.3 + 1) * 20, 1040 + Math.cos(t * 0.4) * 14, 270, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffe7ae";
    ctx.beginPath();
    ctx.arc(1460, 982 + Math.sin(t * 0.5) * 10, 150, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Decorative ring on the left edge.
    ctx.save();
    ctx.strokeStyle = "rgba(23,163,152,0.32)";
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.arc(84, 540 + Math.sin(t * 0.4) * 12, 52, 0, Math.PI * 2);
    ctx.stroke();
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

    // Floating plus mark near the header.
    ctx.save();
    ctx.translate(958 + Math.sin(t * 0.6) * 10, 158 + Math.cos(t * 0.5) * 8);
    ctx.rotate(Math.sin(t * 0.4) * 0.35);
    ctx.strokeStyle = CORAL;
    ctx.lineWidth = 8;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-16, 0);
    ctx.lineTo(16, 0);
    ctx.moveTo(0, -16);
    ctx.lineTo(0, 16);
    ctx.stroke();
    ctx.restore();
  }

  // ── Header ────────────────────────────────────────────────────────────────
  function drawHeader(t, p) {
    var eK = easeOutCubic(seg(p, 0.01, 0.08));
    ctx.save();
    ctx.globalAlpha = eK;
    ctx.fillStyle = CORAL;
    roundRect(112, 82, 18, 18, 5);
    ctx.fill();
    setFont("800", 22);
    ctx.fillStyle = INK;
    ctx.globalAlpha = eK * 0.66;
    spacedText(kicker.toUpperCase().slice(0, 32), 146, 80, 3.2);
    ctx.restore();

    var eT = easeOutCubic(seg(p, 0.03, 0.14));
    ctx.save();
    ctx.globalAlpha = eT;
    ctx.fillStyle = INK;
    setFont("800", titleLayout.size);
    for (var i = 0; i < titleLayout.lines.length; i++) {
      ctx.fillText(
        titleLayout.lines[i],
        112,
        titleTop + i * titleLayout.lineHeight + (1 - eT) * 30,
      );
    }
    ctx.restore();

    if (subLayout) {
      var eS = easeOutCubic(seg(p, 0.08, 0.19));
      ctx.save();
      ctx.globalAlpha = eS * 0.7;
      ctx.fillStyle = INK;
      setFont("600", subLayout.size);
      for (var j = 0; j < subLayout.lines.length; j++) {
        ctx.fillText(subLayout.lines[j], 114, subTop + j * subLayout.lineHeight + (1 - eS) * 20);
      }
      ctx.restore();
    }
  }

  // ── Display board ─────────────────────────────────────────────────────────
  function drawScreen(t, p) {
    var enter = easeOutCubic(seg(p, 0.16, 0.28));
    if (enter <= 0) return;
    ctx.save();
    ctx.globalAlpha = enter;
    ctx.translate((1 - enter) * 80, (1 - enter) * 26);

    // Shadow + board.
    ctx.fillStyle = "rgba(31,36,48,0.12)";
    roundRect(1020, 266, 780, 500, 38);
    ctx.fill();
    ctx.fillStyle = CREAM;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5.5;
    roundRect(1010, 250, 780, 500, 38);
    ctx.fill();
    ctx.stroke();

    // Window dots + label.
    var dotsE = clamp01(seg(p, 0.2, 0.27) * 1.4);
    ctx.globalAlpha = enter * dotsE;
    var dotColors = [CORAL, YELLOW, TEAL];
    for (var di = 0; di < 3; di++) {
      ctx.fillStyle = dotColors[di];
      ctx.beginPath();
      ctx.arc(1060 + di * 26, 290, 8, 0, Math.PI * 2);
      ctx.fill();
    }
    setFont("800", 18);
    ctx.fillStyle = "rgba(31,36,48,0.52)";
    ctx.textBaseline = "middle";
    spacedText("LIVE PREVIEW", 1138, 291, 2.3);
    ctx.textBaseline = "top";

    // Screen title.
    var stE = easeOutCubic(seg(p, 0.22, 0.32));
    ctx.globalAlpha = enter * stE;
    ctx.fillStyle = INK;
    setFont("800", screenTitleLayout.size);
    for (var i = 0; i < screenTitleLayout.lines.length; i++) {
      ctx.fillText(
        screenTitleLayout.lines[i],
        1054,
        324 + i * screenTitleLayout.lineHeight + (1 - stE) * 12,
      );
    }

    // Divider.
    ctx.save();
    ctx.globalAlpha = enter * 0.9;
    ctx.strokeStyle = "rgba(31,36,48,0.08)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(1374, 464);
    ctx.lineTo(1374, 700);
    ctx.stroke();
    ctx.restore();

    // Bars.
    var barX0 = 1062;
    var barW = 44;
    var barGap = 30;
    var barTop = 478;
    var barBase = 690;
    var barMaxH = barBase - barTop;
    for (var b = 0; b < 4; b++) {
      var be = easeOutCubic(seg(p, 0.26 + b * 0.04, 0.46 + b * 0.04));
      var x = barX0 + b * (barW + barGap);
      ctx.globalAlpha = enter * 0.9;
      ctx.fillStyle = "#f2e7d7";
      roundRect(x, barTop, barW, barMaxH, 12);
      ctx.fill();
      var h = barMaxH * (bars[b] / barNice) * be;
      if (h > 1) {
        ctx.fillStyle = BAR_COLORS[b];
        roundRect(x, barBase - h, barW, h, Math.min(12, h));
        ctx.fill();
      }
    }
    // Baseline.
    ctx.globalAlpha = enter * 0.9 * clamp01(seg(p, 0.24, 0.32));
    ctx.strokeStyle = "rgba(31,36,48,0.16)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(1054, 690);
    ctx.lineTo(1342, 690);
    ctx.stroke();

    // Right stat column.
    ctx.globalAlpha = enter * easeOutCubic(seg(p, 0.24, 0.32));
    setFont("800", 17);
    ctx.fillStyle = "rgba(31,36,48,0.5)";
    ctx.textBaseline = "middle";
    spacedText("THIS WEEK", 1410, 486, 2.4);
    ctx.textBaseline = "top";

    var countE = easeOutCubic(seg(p, 0.28, 0.52));
    var shown = statValue * countE;
    ctx.globalAlpha = enter;
    ctx.fillStyle = INK;
    setFont("800", 88);
    var numText = formatNumber(shown, statDecimals);
    ctx.fillText(numText, 1404, 502);
    var numW = ctx.measureText(numText).width;
    ctx.fillStyle = CORAL_DEEP;
    setFont("800", 40);
    ctx.fillText(statSuffix, 1410 + numW + 6, 544);

    var labE = easeOutCubic(seg(p, 0.44, 0.52));
    ctx.globalAlpha = enter * labE;
    ctx.fillStyle = "rgba(31,36,48,0.62)";
    setFont("600", 26);
    ctx.fillText(statLabel, 1410, 626);

    // Progress bar.
    var pe = easeOutCubic(seg(p, 0.3, 0.56));
    ctx.globalAlpha = enter * labE;
    ctx.fillStyle = "#f2e7d7";
    roundRect(1410, 676, 290, 16, 8);
    ctx.fill();
    var pw = 290 * clamp01(statValue / 100) * pe;
    if (pw > 2) {
      ctx.fillStyle = CORAL;
      roundRect(1410, 676, pw, 16, Math.min(8, pw));
      ctx.fill();
    }
    ctx.restore();
  }

  // ── Character ─────────────────────────────────────────────────────────────
  function drawArm(sx, sy, hx, hy, side) {
    var flip = hy - sy > 0 ? -side : side;
    var j = limb(sx, sy, hx, hy, 74, 74, flip);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 58;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(j.ex, j.ey);
    ctx.lineTo(j.hx, j.hy);
    ctx.stroke();
    ctx.strokeStyle = BLUE;
    ctx.lineWidth = 46;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(j.ex, j.ey);
    ctx.lineTo(j.hx, j.hy);
    ctx.stroke();
    ctx.fillStyle = SKIN;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.arc(j.hx, j.hy, 27, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    return { x: j.hx, y: j.hy };
  }

  function drawHead(tx, headY, tilt, lookX, lookY, blink, mouthOpen, browUp) {
    ctx.save();
    ctx.translate(tx, headY);
    ctx.rotate(tilt);

    // Ears.
    ctx.fillStyle = SKIN;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.arc(-88, 12, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(88, 12, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Head block.
    ctx.fillStyle = SKIN;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6;
    roundRect(-88, -80, 176, 156, 62);
    ctx.fill();
    ctx.stroke();

    // Hair, clipped inside the head shape.
    ctx.save();
    roundRect(-88, -80, 176, 156, 62);
    ctx.clip();
    ctx.fillStyle = HAIR;
    roundRect(-94, -92, 188, 80, 44);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(42, -24, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Eyes.
    var eyeY = 2;
    for (var s = -1; s <= 1; s += 2) {
      var ex = s * 34;
      var eyeH = Math.max(2.5, 22 * (1 - blink * 0.92));
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = INK;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.ellipse(ex, eyeY, 18, eyeH, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (blink < 0.55) {
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.arc(ex + lookX, eyeY + lookY, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(ex + lookX - 3, eyeY + lookY - 4, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      // Brows.
      ctx.strokeStyle = INK;
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(ex - 15, -42 - browUp + s * 1);
      ctx.lineTo(ex + 15, -45 - browUp - s * 2);
      ctx.stroke();
    }

    // Blush.
    ctx.fillStyle = "rgba(255,122,89,0.34)";
    ctx.beginPath();
    ctx.ellipse(-62, 38, 16, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(62, 38, 16, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    // Mouth.
    var mx = lookX * 0.8;
    if (mouthOpen > 0.16) {
      var mh = 8 + mouthOpen * 18;
      ctx.fillStyle = "#5a2c2c";
      ctx.beginPath();
      ctx.ellipse(mx, 48 + mh * 0.3, 21, mh, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ff8f7a";
      ctx.beginPath();
      ctx.ellipse(mx, 51 + mh * 0.65, 11, Math.min(6, mh * 0.4), 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = INK;
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(mx - 20, 46);
      ctx.quadraticCurveTo(mx, 62, mx + 20, 46);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawCharacter(t, p) {
    var pop = easeOutBack(seg(p, 0.02, 0.18));
    var alpha = clamp01(seg(p, 0.01, 0.055) * 1.6);
    if (alpha <= 0) return;

    var bob = Math.sin(t * 2.2) * 4;
    var sway = Math.sin(t * 1.3) * 4;
    var tx = BASE_X + sway;
    var dy = (1 - pop) * 300 - bob;

    // Ground shadow stays on the floor while the character pops up.
    ctx.save();
    ctx.globalAlpha = alpha * clamp01(pop);
    ctx.fillStyle = "rgba(31,36,48,0.13)";
    ctx.beginPath();
    ctx.ellipse(BASE_X, 942, 132 * Math.max(0.2, clamp01(pop)), 16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Gesture weights.
    var wWave = smooth(p, 0.16, 0.23) * (1 - smooth(p, 0.38, 0.45));
    var wPoint = smooth(p, 0.43, 0.51) * (1 - smooth(p, 0.66, 0.73));
    var wCheer = smooth(p, 0.71, 0.8);
    var wHip = smooth(p, 0.15, 0.23);

    function mix(a, b, w) {
      return { x: lerp(a.x, b.x, w), y: lerp(a.y, b.y, w) };
    }

    // Right hand: rest -> wave -> point at the board -> cheer.
    var handR = { x: tx + 112, y: 706 + bob * 0.6 };
    handR = mix(
      handR,
      { x: tx + 164 + Math.sin(t * 9.5) * 24, y: 522 + Math.cos(t * 9.5) * 6 + bob * 0.3 },
      wWave,
    );
    handR = mix(
      handR,
      { x: tx + 236 + Math.sin(t * 2.4) * 4, y: 590 + Math.sin(t * 2.1) * 4 },
      wPoint,
    );
    handR = mix(
      handR,
      { x: tx + 170 + Math.sin(t * 4.3) * 10, y: 506 + Math.sin(t * 3.0) * 8 },
      wCheer,
    );
    // Left hand: rest -> hip -> raised cheer.
    var handL = { x: tx - 112, y: 706 + bob * 0.6 };
    handL = mix(handL, { x: tx - 106, y: 714 + bob * 0.3 }, wHip);
    handL = mix(
      handL,
      { x: tx - 164 + Math.sin(t * 4.1 + 1) * 10, y: 536 + Math.sin(t * 3.2) * 8 },
      wCheer,
    );

    // Blink and mouth.
    var ph = (t + 0.8) % 2.6;
    var blink = ph < 0.14 ? Math.sin((ph / 0.14) * Math.PI) : 0;
    var talk =
      smooth(p, 0.18, 0.22) * (1 - smooth(p, 0.33, 0.38)) +
      smooth(p, 0.43, 0.47) * (1 - smooth(p, 0.54, 0.59)) * 0.8;
    var mouthOpen = talk * (0.35 + 0.65 * Math.abs(Math.sin(t * 12.5)));
    var lookX = wPoint * 8 + wCheer * 2;
    var lookY = -wPoint * 2 + Math.sin(t * 1.1) * 1.2;
    var headTilt = wPoint * 0.11 - wCheer * 0.035 + Math.sin(t * 1.4) * 0.012;
    var browUp = wPoint * 8 + wCheer * 10;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(0, dy);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Legs.
    ctx.strokeStyle = NAVY;
    ctx.lineWidth = 50;
    ctx.beginPath();
    ctx.moveTo(BASE_X - 44, 782);
    ctx.lineTo(BASE_X - 46, 896);
    ctx.moveTo(BASE_X + 44, 782);
    ctx.lineTo(BASE_X + 46, 896);
    ctx.stroke();

    // Shoes.
    ctx.fillStyle = CORAL_DEEP;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5.5;
    roundRect(BASE_X - 88, 890, 84, 38, 19);
    ctx.fill();
    ctx.stroke();
    roundRect(BASE_X + 4, 890, 84, 38, 19);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    roundRect(BASE_X - 74, 898, 30, 7, 3.5);
    ctx.fill();
    roundRect(BASE_X + 18, 898, 30, 7, 3.5);
    ctx.fill();

    // Left arm (behind torso).
    drawArm(tx - 80, 646, handL.x, handL.y, -1);

    // Torso.
    ctx.fillStyle = BLUE;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6;
    roundRect(tx - 96, 600, 192, 184, 62);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = BLUE_LIGHT;
    roundRect(tx - 42, 706, 84, 48, 18);
    ctx.fill();
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = 7;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(tx - 18, 606);
    ctx.lineTo(tx - 22, 636);
    ctx.moveTo(tx + 18, 606);
    ctx.lineTo(tx + 22, 636);
    ctx.stroke();

    // Neck.
    ctx.fillStyle = SKIN_SHADE;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5.5;
    roundRect(tx - 24, 566, 48, 48, 14);
    ctx.fill();
    ctx.stroke();

    // Head.
    drawHead(tx, 510 + bob * 0.35, headTilt, lookX, lookY, blink, mouthOpen, browUp);

    // Right arm (in front).
    var hand = drawArm(tx + 80, 646, handR.x, handR.y, 1);
    if (wPoint > 0.4) {
      var fa = clamp01((wPoint - 0.4) / 0.4);
      ctx.save();
      ctx.globalAlpha = alpha * fa;
      ctx.lineCap = "round";
      ctx.strokeStyle = INK;
      ctx.lineWidth = 26;
      ctx.beginPath();
      ctx.moveTo(hand.x + 8, hand.y - 6);
      ctx.lineTo(hand.x + 38, hand.y - 18);
      ctx.stroke();
      ctx.strokeStyle = SKIN;
      ctx.lineWidth = 15;
      ctx.beginPath();
      ctx.moveTo(hand.x + 10, hand.y - 7);
      ctx.lineTo(hand.x + 36, hand.y - 17);
      ctx.stroke();
      ctx.restore();
    }
    if (wWave > 0.15) {
      ctx.save();
      ctx.globalAlpha = alpha * wWave * 0.9;
      ctx.strokeStyle = CORAL_DEEP;
      ctx.lineWidth = 7;
      ctx.lineCap = "round";
      for (var k = 0; k < 3; k++) {
        var ang = -0.85 + k * 0.42 + Math.sin(t * 6 + k) * 0.12;
        var rr = 50 + (k % 2) * 12;
        ctx.beginPath();
        ctx.arc(hand.x, hand.y, rr, ang, ang + 0.36);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }

  // ── Speech bubble ─────────────────────────────────────────────────────────
  function drawBubble(t, p) {
    var eIn = seg(p, 0.2, 0.28);
    var out = seg(p, 0.35, 0.42);
    var alpha = clamp01(seg(p, 0.19, 0.23) * 1.5) * (1 - out);
    if (alpha <= 0) return;
    var pop = easeOutBack(eIn);
    var bcx = bubbleX + bubbleW / 2;
    var bcy = bubbleY + bubbleH / 2;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(bcx, bcy);
    ctx.scale(0.72 + 0.28 * pop, 0.72 + 0.28 * pop);
    ctx.translate(-bcx, -bcy);

    // Thought trail toward the head.
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(bubbleX + bubbleW * 0.62, bubbleY + bubbleH + 20, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(bubbleX + bubbleW * 0.62 - 24, bubbleY + bubbleH + 44, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Bubble.
    ctx.fillStyle = "rgba(31,36,48,0.1)";
    roundRect(bubbleX + 5, bubbleY + 6, bubbleW, bubbleH, 30);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5.5;
    roundRect(bubbleX, bubbleY, bubbleW, bubbleH, 30);
    ctx.fill();
    ctx.stroke();

    // Text.
    ctx.fillStyle = INK;
    setFont("700", bubbleLayout.size);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (var i = 0; i < bubbleLayout.lines.length; i++) {
      ctx.fillText(bubbleLayout.lines[i], bcx, bubbleY + 19 + (i + 0.5) * bubbleLayout.lineHeight);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.restore();
  }

  // ── Confetti ──────────────────────────────────────────────────────────────
  function drawConfetti(t, p) {
    var cp = seg(p, 0.76, 0.99);
    if (cp <= 0) return;
    for (var i = 0; i < confetti.length; i++) {
      var c = confetti[i];
      var local = clamp01((cp - c.delay) / (1 - c.delay));
      if (local <= 0) continue;
      var e = easeOutCubic(local);
      var x = c.x0 + Math.cos(c.angle) * c.speed * e;
      var y = c.y0 + Math.sin(c.angle) * c.speed * e + 640 * local * local;
      var alpha = (1 - seg(local, 0.5, 1)) * 0.95;
      if (alpha <= 0) continue;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      ctx.rotate(c.spin * local);
      ctx.fillStyle = c.color;
      if (c.shape === 0) {
        ctx.beginPath();
        ctx.arc(0, 0, c.size * 0.55, 0, Math.PI * 2);
        ctx.fill();
      } else if (c.shape === 1) {
        roundRect(-c.size / 2, -c.size / 3, c.size, (c.size * 2) / 3, 3);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(0, -c.size / 2);
        ctx.lineTo(c.size / 2, c.size / 2);
        ctx.lineTo(-c.size / 2, c.size / 2);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // ── Frame ─────────────────────────────────────────────────────────────────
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
    drawHeader(t, p);
    drawScreen(t, p);
    drawCharacter(t, p);
    drawBubble(t, p);
    drawConfetti(t, p);
  }

  S.onFrame(function (seconds, progress) {
    var t = Math.max(0, Number(seconds) || 0);
    var p = Math.max(0, Math.min(1, Number(progress) || 0));
    draw(t, p);
  });
})();
