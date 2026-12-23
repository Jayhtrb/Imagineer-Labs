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
    "How it works";
  var SUBTITLE =
    (S.spec && typeof S.spec.subtitle === "string" && S.spec.subtitle) || DEFAULTS.subtitle || "";

  var k = Math.min((S.width || 1920) / 1920, (S.height || 1080) / 1080);
  document.documentElement.style.setProperty("--k", String(k));

  function clean(value, fallback) {
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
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
  function byId(id) {
    return document.getElementById(id);
  }

  // ── Copy ──────────────────────────────────────────────────────────────────
  var stepDefaults = ["Ask", "Imagine", "Make it"];
  var noteDefaults = [
    "Start with a real question.",
    "Sketch the simplest idea.",
    "Ship it, then learn.",
  ];
  var srcSteps = Array.isArray(DATA.steps) && DATA.steps.length ? DATA.steps : stepDefaults;
  var srcNotes = Array.isArray(DATA.notes) && DATA.notes.length ? DATA.notes : noteDefaults;
  var steps = [];
  var notes = [];
  for (var i = 0; i < 3; i++) {
    steps.push(clean(srcSteps[i], stepDefaults[i]));
    notes.push(clean(srcNotes[i], noteDefaults[i]));
  }
  var footerText = clean(DATA.footer, "DRAWN LIVE · ONE IDEA AT A TIME");

  // ── Handwritten title (per-letter jitter, deterministic) ──────────────────
  var titleEl = byId("wb-title");
  (function handwrite() {
    titleEl.textContent = "";
    for (var c = 0; c < TITLE.length; c++) {
      var ch = TITLE.charAt(c);
      var span = document.createElement("span");
      if (ch === " ") {
        span.textContent = "\u00A0";
      } else {
        span.textContent = ch;
        var rot = (hash(c + 11) - 0.5) * 5.2;
        var dy = (hash(c + 47) - 0.5) * 7;
        span.style.transform =
          "rotate(" + rot.toFixed(2) + "deg) translateY(" + dy.toFixed(2) + "px)";
      }
      titleEl.appendChild(span);
    }
  })();
  var titleSize = 78;
  titleEl.style.fontSize = titleSize + "px";
  while (titleEl.offsetWidth > 1360 && titleSize > 38) {
    titleSize -= 2;
    titleEl.style.fontSize = titleSize + "px";
  }
  if (titleEl.offsetWidth > 1420) {
    titleEl.style.maxWidth = "1420px";
    titleEl.style.overflow = "hidden";
  }

  // Squiggle underline sized to the measured title.
  var underline = byId("wb-underline");
  var underY = 62 + titleSize * 1.07 + 26;
  (function buildUnderline() {
    var x0 = 122;
    var x1 = x0 + Math.max(230, Math.min(1380, titleEl.offsetWidth * 0.96));
    var y = underY;
    var d = "M " + x0 + " " + y;
    var cx = x0;
    var up = true;
    while (cx < x1 - 2) {
      var nx = Math.min(cx + 46, x1);
      d +=
        " Q " +
        ((cx + nx) / 2).toFixed(1) +
        " " +
        (y + (up ? -11 : 9)) +
        " " +
        nx.toFixed(1) +
        " " +
        y;
      cx = nx;
      up = !up;
    }
    underline.setAttribute("d", d);
  })();

  var subEl = byId("wb-sub");
  if (SUBTITLE) {
    subEl.textContent = SUBTITLE;
    subEl.style.top = underY + 22 + "px";
    var subSize = 35;
    subEl.style.fontSize = subSize + "px";
    while (subEl.offsetWidth > 1300 && subSize > 20) {
      subSize -= 1;
      subEl.style.fontSize = subSize + "px";
    }
  } else {
    subEl.style.display = "none";
  }

  // ── Step labels, notes and highlighter swashes ────────────────────────────
  var labelEls = [];
  var noteEls = [];
  var hlEls = [];
  var hlGroup = byId("wb-highlights");
  var stepX = [360, 960, 1560];
  var hlColors = ["#1b998b", "#ffd54a", "#e4572e"];
  var labelSizes = [];

  for (var s = 0; s < 3; s++) {
    var labelEl = byId("wb-label-" + (s + 1));
    var noteEl = byId("wb-note-" + (s + 1));
    labelEl.textContent = steps[s];
    noteEl.textContent = notes[s];
    var lSize = 58;
    labelEl.style.fontSize = lSize + "px";
    while (labelEl.offsetWidth > 430 && lSize > 34) {
      lSize -= 2;
      labelEl.style.fontSize = lSize + "px";
    }
    labelSizes.push(lSize);
    labelEls.push(labelEl);
    noteEls.push(noteEl);

    // Highlighter swash behind the label.
    var w = labelEl.offsetWidth + 30;
    var x0 = stepX[s] - w / 2;
    var x1 = stepX[s] + w / 2;
    var y = 744 + 10 + lSize * 0.66;
    var hl = document.createElementNS(byId("wb-svg").namespaceURI, "path");
    hl.setAttribute("class", "wb-highlight");
    hl.setAttribute("pathLength", "1");
    hl.setAttribute("stroke", hlColors[s]);
    hl.setAttribute(
      "d",
      "M " +
        x0.toFixed(1) +
        " " +
        (y + 4).toFixed(1) +
        " C " +
        (x0 + w * 0.3).toFixed(1) +
        " " +
        (y - 10).toFixed(1) +
        ", " +
        (x0 + w * 0.62).toFixed(1) +
        " " +
        (y + 12).toFixed(1) +
        ", " +
        x1.toFixed(1) +
        " " +
        (y - 2).toFixed(1),
    );
    hl.style.strokeDasharray = "1";
    hl.style.strokeDashoffset = "1";
    hlGroup.appendChild(hl);
    hlEls.push(hl);
  }

  // ── Stroke draw-on schedule (progress fractions) ──────────────────────────
  var DRAW = {
    "wb-underline": [0.015, 0.06],
    "wb-mag": [0.07, 0.145],
    "wb-qmark": [0.13, 0.175],
    "wb-qdot": [0.175, 0.19],
    "wb-handle": [0.165, 0.2],
    "wb-arrow1-line": [0.19, 0.235],
    "wb-arrow1-head": [0.225, 0.25],
    "wb-bulb-hl": [0.2, 0.28],
    "wb-bulb": [0.21, 0.31],
    "wb-filament": [0.29, 0.33],
    "wb-bulb-base1": [0.31, 0.335],
    "wb-bulb-base2": [0.32, 0.345],
    "wb-arrow2-line": [0.32, 0.365],
    "wb-arrow2-head": [0.355, 0.38],
    "wb-rocket-hl": [0.35, 0.44],
    "wb-rocket": [0.37, 0.48],
    "wb-window": [0.46, 0.5],
    "wb-fin-left": [0.48, 0.52],
    "wb-fin-right": [0.5, 0.54],
    "wb-flame": [0.52, 0.56],
    "wb-check": [0.68, 0.75],
  };
  var strokeEntries = [];
  for (var id in DRAW) {
    var node = byId(id);
    if (!node) continue;
    node.style.strokeDasharray = "1";
    node.style.strokeDashoffset = "1";
    strokeEntries.push({ el: node, timing: DRAW[id] });
  }
  var rayEls = Array.prototype.slice.call(byId("wb-rays").querySelectorAll("path"));
  for (var r = 0; r < rayEls.length; r++) {
    rayEls[r].style.strokeDasharray = "1";
    rayEls[r].style.strokeDashoffset = "1";
  }
  var sparkEls = Array.prototype.slice.call(byId("wb-sparkles").querySelectorAll("path"));
  for (var sp = 0; sp < sparkEls.length; sp++) {
    sparkEls[sp].style.strokeDasharray = "1";
    sparkEls[sp].style.strokeDashoffset = "1";
  }

  var labelTiming = [
    { hl: [0.19, 0.26], label: [0.2, 0.27], note: [0.25, 0.31] },
    { hl: [0.33, 0.4], label: [0.34, 0.41], note: [0.39, 0.45] },
    { hl: [0.51, 0.58], label: [0.52, 0.59], note: [0.57, 0.63] },
  ];

  // ── Marker hint: follows the active stroke tip ────────────────────────────
  var marker = byId("wb-marker");
  var markerTasks = [
    { el: byId("wb-underline"), a: 0.015, b: 0.06 },
    { el: byId("wb-mag"), a: 0.07, b: 0.145 },
    { el: byId("wb-arrow1-line"), a: 0.195, b: 0.23 },
    { el: byId("wb-bulb"), a: 0.22, b: 0.31 },
    { el: byId("wb-arrow2-line"), a: 0.32, b: 0.365 },
    { el: byId("wb-rocket"), a: 0.38, b: 0.48 },
    { el: byId("wb-check"), a: 0.68, b: 0.75 },
  ];
  (function initMarker() {
    for (var m = 0; m < markerTasks.length; m++) {
      var task = markerTasks[m];
      var len = 1;
      try {
        len = task.el.getTotalLength() || 1;
      } catch (err) {
        len = 1;
      }
      task.len = len;
      try {
        var p0 = task.el.getPointAtLength(0);
        var p1 = task.el.getPointAtLength(len);
        task.start = { x: p0.x, y: p0.y };
        task.end = { x: p1.x, y: p1.y };
      } catch (err2) {
        task.start = { x: 0, y: 0 };
        task.end = { x: 0, y: 0 };
      }
    }
  })();

  function markerPosition(p) {
    for (var m = 0; m < markerTasks.length; m++) {
      var task = markerTasks[m];
      if (p <= task.a) {
        var prev = m === 0 ? null : markerTasks[m - 1];
        if (!prev) return task.start;
        var e = easeInOutCubic(seg(p, prev.b, task.a));
        return { x: lerp(prev.end.x, task.start.x, e), y: lerp(prev.end.y, task.start.y, e) };
      }
      if (p <= task.b) {
        var local = easeInOutCubic((p - task.a) / (task.b - task.a));
        try {
          var pt = task.el.getPointAtLength(task.len * local);
          return { x: pt.x, y: pt.y };
        } catch (err) {
          return task.end;
        }
      }
    }
    return markerTasks[markerTasks.length - 1].end;
  }

  var tagEl = document.querySelector(".wb-tag");
  var footEl = byId("wb-foot");
  footEl.textContent = footerText;

  // ── Per-frame render ──────────────────────────────────────────────────────
  S.onFrame(function (seconds, progress) {
    var p = Math.max(0, Math.min(1, Number(progress) || 0));

    // Header.
    var eTitle = easeOutCubic(seg(p, 0.004, 0.08));
    titleEl.style.opacity = String(eTitle);
    titleEl.style.transform =
      "translateY(" +
      ((1 - eTitle) * 18).toFixed(2) +
      "px) rotate(" +
      (-1.1 * eTitle).toFixed(2) +
      "deg)";
    var eTag = easeOutCubic(seg(p, 0.0, 0.07));
    tagEl.style.opacity = String(eTag);
    if (SUBTITLE) {
      var eSub = easeOutCubic(seg(p, 0.05, 0.13));
      subEl.style.clipPath = "inset(0 " + ((1 - eSub) * 100).toFixed(2) + "% 0 0)";
    }

    // Stroke draw-on.
    for (var i = 0; i < strokeEntries.length; i++) {
      var entry = strokeEntries[i];
      var e = easeInOutCubic(seg(p, entry.timing[0], entry.timing[1]));
      entry.el.style.strokeDashoffset = String(1 - e);
    }
    for (var r = 0; r < rayEls.length; r++) {
      var er = easeOutCubic(seg(p, 0.3 + r * 0.01, 0.36 + r * 0.01));
      rayEls[r].style.strokeDashoffset = String(1 - er);
    }
    for (var sp = 0; sp < sparkEls.length; sp++) {
      var es = easeOutBack(seg(p, 0.75 + sp * 0.02, 0.84 + sp * 0.02));
      sparkEls[sp].style.strokeDashoffset = String(1 - clamp01(es));
    }

    // Label + note wipes and highlighter swashes.
    for (var st = 0; st < 3; st++) {
      var timing = labelTiming[st];
      var eHl = easeInOutCubic(seg(p, timing.hl[0], timing.hl[1]));
      hlEls[st].style.strokeDashoffset = String(1 - eHl);
      var eL = easeOutCubic(seg(p, timing.label[0], timing.label[1]));
      labelEls[st].style.clipPath = "inset(0 " + ((1 - eL) * 100).toFixed(2) + "% 0 0)";
      var eN = easeOutCubic(seg(p, timing.note[0], timing.note[1]));
      noteEls[st].style.clipPath = "inset(0 " + ((1 - eN) * 100).toFixed(2) + "% 0 0)";
    }

    // Marker travels with the current stroke, fading out for the final poster.
    var markerOpacity = clamp01(seg(p, 0.008, 0.025)) * (1 - clamp01(seg(p, 0.74, 0.82)));
    marker.setAttribute("opacity", markerOpacity.toFixed(3));
    if (markerOpacity > 0.001) {
      var pos = markerPosition(p);
      marker.setAttribute(
        "transform",
        "translate(" + pos.x.toFixed(2) + " " + pos.y.toFixed(2) + ") rotate(-42)",
      );
    }

    // Footer note.
    var eFoot = easeOutCubic(seg(p, 0.7, 0.84));
    footEl.style.opacity = String(eFoot);
  });
})();
