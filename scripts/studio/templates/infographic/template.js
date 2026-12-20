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
    "Small changes, big momentum";
  var SUBTITLE =
    (S.spec && typeof S.spec.subtitle === "string" && S.spec.subtitle) || DEFAULTS.subtitle || "";

  var stage = document.querySelector(".ig-stage");
  var k = Math.min((S.width || 1920) / 1920, (S.height || 1080) / 1080);
  document.documentElement.style.setProperty("--k", String(k));

  function clean(value, fallback) {
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
  }
  function num(value, fallback) {
    var n = Number(value);
    return isFinite(n) ? n : fallback;
  }
  function int(value, fallback, lo, hi) {
    var n = Math.round(num(value, fallback));
    return Math.max(lo, Math.min(hi, n));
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
  function easeOutBack(x) {
    var c1 = 1.70158;
    var c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  function formatNumber(value, decimals) {
    if (!isFinite(value)) value = 0;
    var neg = value < 0;
    var fixed = Math.abs(value).toFixed(decimals);
    var parts = fixed.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "-" : "") + parts.join(".");
  }
  function fitSingleLine(el, maxSize, minSize) {
    var size = maxSize;
    el.style.fontSize = size + "px";
    while (el.scrollWidth > el.clientWidth + 1 && size > minSize) {
      size -= 2;
      el.style.fontSize = size + "px";
    }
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

  // ── Header ────────────────────────────────────────────────────────────────
  var kickerEl = document.getElementById("ig-kicker");
  kickerEl.textContent = clean(DATA.kicker, "IMPACT REPORT — 2026");
  var titleEl = document.getElementById("ig-title");
  titleEl.textContent = TITLE;
  fitSingleLine(titleEl, 74, 36);
  var subEl = document.getElementById("ig-sub");
  if (SUBTITLE) {
    subEl.textContent = SUBTITLE;
    fitSingleLine(subEl, 28, 18);
  } else {
    subEl.style.display = "none";
  }
  document.getElementById("ig-head-num").textContent = clean(DATA.pageLabel, "01 / 04");

  // ── Stat cards ────────────────────────────────────────────────────────────
  var defStats = Array.isArray(DEF.stats) ? DEF.stats : [];
  var inStats = Array.isArray(DATA.stats) && DATA.stats.length ? DATA.stats : defStats;
  var stats = [];
  for (var i = 0; i < 3; i++) {
    var rawStat = inStats[i] && typeof inStats[i] === "object" ? inStats[i] : {};
    var defStat = defStats[i] && typeof defStats[i] === "object" ? defStats[i] : {};
    stats.push({
      label: clean(rawStat.label, clean(defStat.label, "Metric " + (i + 1))),
      value: num(rawStat.value, num(defStat.value, 0)),
      suffix:
        typeof rawStat.suffix === "string"
          ? rawStat.suffix
          : typeof defStat.suffix === "string"
            ? defStat.suffix
            : "",
      decimals: int(rawStat.decimals, int(defStat.decimals, 0, 0, 2), 0, 2),
      delta: clean(rawStat.delta, clean(defStat.delta, "")),
    });
  }
  var statsEl = document.querySelector(".ig-stats");
  var cardEls = Array.prototype.slice.call(document.querySelectorAll(".ig-stat"));
  var cardRefs = cardEls.map(function (card, idx) {
    var st = stats[idx] || stats[0];
    card.querySelector('[data-el="label"]').textContent = st.label;
    card.querySelector('[data-el="suffix"]').textContent = st.suffix;
    var deltaText = card.querySelector('[data-el="delta"]');
    deltaText.textContent = st.delta;
    var delta = deltaText.parentElement;
    if (!st.delta) {
      delta.style.display = "none";
    } else if (/^[-−▼]/.test(st.delta)) {
      // Declines get a down arrow and a warm pill instead of the green "up" chip.
      delta.classList.add("ig-delta-down");
      var arrow = delta.querySelector(".ig-delta-arrow");
      if (arrow) arrow.textContent = "▼";
    }
    return {
      card: card,
      number: card.querySelector('[data-el="number"]'),
      delta: delta,
      st: st,
      last: "",
    };
  });

  // ── Bar chart ─────────────────────────────────────────────────────────────
  var barUnit = clean(DATA.barUnit, "%");
  var defBars = Array.isArray(DEF.bars) ? DEF.bars : [];
  var inBars = Array.isArray(DATA.bars) && DATA.bars.length ? DATA.bars : defBars;
  var barPalette = ["#ff6b35", "#0e7c7b", "#3a5ccc", "#f2b705", "#e05780", "#5b6b7a"];
  var bars = inBars.slice(0, 6).map(function (item, idx) {
    var raw = item && typeof item === "object" ? item : {};
    return {
      label: clean(raw.label, "Item " + (idx + 1)),
      value: Math.max(0, num(raw.value, 0)),
      color: barPalette[idx % barPalette.length],
    };
  });
  if (!bars.length) bars = [{ label: "Item 1", value: 1, color: barPalette[0] }];
  document.getElementById("ig-bar-title").textContent = clean(DATA.barTitle, "Adoption by team");
  var barMaxValue = 1;
  var barDecimals = 0;
  for (var bi = 0; bi < bars.length; bi++) {
    if (bars[bi].value > barMaxValue) barMaxValue = bars[bi].value;
    if (Math.abs(bars[bi].value - Math.round(bars[bi].value)) > 0.001) barDecimals = 1;
  }
  function niceCeil(value) {
    if (!(value > 0)) return 1;
    var mag = Math.pow(10, Math.floor(Math.log(value) / Math.LN10));
    var n = value / mag;
    var f = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return f * mag;
  }
  var niceMax = niceCeil(barMaxValue);
  var tickDecimals = Math.abs(niceMax / 4 - Math.round(niceMax / 4)) > 0.001 ? 1 : 0;

  var svg = document.getElementById("ig-bars");
  var NS = svg.namespaceURI;
  var M = { left: 56, right: 12, top: 36, bottom: 46 };
  var plotW = 900 - M.left - M.right;
  var plotH = 330 - M.top - M.bottom;
  var baseY = M.top + plotH;
  var gGrid = svgEl(NS, "g", {});
  var gBars = svgEl(NS, "g", {});
  var gLabels = svgEl(NS, "g", {});
  svg.appendChild(gGrid);
  svg.appendChild(gBars);
  svg.appendChild(gLabels);

  for (var ti = 0; ti <= 4; ti++) {
    var frac = ti / 4;
    var ty = baseY - frac * plotH;
    gGrid.appendChild(
      svgEl(NS, "line", {
        x1: M.left,
        x2: M.left + plotW,
        y1: ty,
        y2: ty,
        stroke: ti === 0 ? "rgba(22,26,29,0.22)" : "rgba(22,26,29,0.09)",
        "stroke-width": ti === 0 ? 2 : 1.5,
        "stroke-dasharray": ti === 0 ? "none" : "3 7",
      }),
    );
    gGrid.appendChild(
      svgEl(
        NS,
        "text",
        {
          x: M.left - 12,
          y: ty + 6,
          "text-anchor": "end",
          "font-size": 16,
          "font-weight": 600,
          fill: "rgba(22,26,29,0.45)",
        },
        formatNumber(niceMax * frac, tickDecimals) + (ti === 4 ? barUnit : barUnit),
      ),
    );
  }

  function barPath(x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h);
    return (
      "M" +
      x +
      "," +
      (y + h) +
      " L" +
      x +
      "," +
      (y + rr) +
      " Q" +
      x +
      "," +
      y +
      " " +
      (x + rr) +
      "," +
      y +
      " L" +
      (x + w - rr) +
      "," +
      y +
      " Q" +
      (x + w) +
      "," +
      y +
      " " +
      (x + w) +
      "," +
      (y + rr) +
      " L" +
      (x + w) +
      "," +
      (y + h) +
      " Z"
    );
  }

  var slot = plotW / bars.length;
  var barW = Math.min(80, Math.max(30, slot * 0.5));
  var barRefs = bars.map(function (bar, idx) {
    var x = M.left + slot * idx + (slot - barW) / 2;
    var path = svgEl(NS, "path", { fill: bar.color, d: "" });
    gBars.appendChild(path);
    var valueText = svgEl(
      NS,
      "text",
      {
        x: x + barW / 2,
        y: baseY - 12,
        "text-anchor": "middle",
        "font-size": 22,
        "font-weight": 800,
        fill: "#161a1d",
      },
      formatNumber(0, barDecimals) + barUnit,
    );
    gLabels.appendChild(valueText);
    var catLabel = bar.label.length > 12 ? bar.label.slice(0, 11) + "…" : bar.label;
    var catText = svgEl(
      NS,
      "text",
      {
        x: x + barW / 2,
        y: baseY + 32,
        "text-anchor": "middle",
        "font-size": 19,
        "font-weight": 700,
        fill: "rgba(22,26,29,0.64)",
      },
      catLabel,
    );
    gLabels.appendChild(catText);
    return { path: path, valueText: valueText, x: x, value: bar.value };
  });

  // ── Donut chart ───────────────────────────────────────────────────────────
  var donutData = DATA.donut && typeof DATA.donut === "object" ? DATA.donut : {};
  var defDonut = DEF.donut && typeof DEF.donut === "object" ? DEF.donut : {};
  var segPalette = ["#ff6b35", "#0e7c7b", "#f2b705", "#3a5ccc", "#e05780"];
  var segSource =
    Array.isArray(donutData.segments) && donutData.segments.length
      ? donutData.segments
      : Array.isArray(defDonut.segments)
        ? defDonut.segments
        : [];
  var segs = [];
  for (var si = 0; si < Math.min(5, segSource.length); si++) {
    var sg = segSource[si] && typeof segSource[si] === "object" ? segSource[si] : {};
    var sv = Math.max(0, num(sg.value, 0));
    var sc =
      typeof sg.color === "string" && /^#[0-9a-fA-F]{6}$/.test(sg.color)
        ? sg.color
        : segPalette[si % segPalette.length];
    segs.push({ label: clean(sg.label, "Segment " + (si + 1)), value: sv, color: sc });
  }
  if (!segs.length) {
    segs = [
      { label: "On track", value: 72, color: "#ff6b35" },
      { label: "At risk", value: 18, color: "#0e7c7b" },
      { label: "Delayed", value: 10, color: "#f2b705" },
    ];
  }
  var segTotal = 0;
  for (var sj = 0; sj < segs.length; sj++) segTotal += segs[sj].value;
  if (!(segTotal > 0)) segTotal = 1;
  var donutValue = Math.max(
    0,
    num(donutData.value, num(defDonut.value, (segs[0].value / segTotal) * 100)),
  );
  var donutDecimals = Math.abs(donutValue - Math.round(donutValue)) > 0.001 ? 1 : 0;
  var donutLabel = clean(donutData.label, clean(defDonut.label, "on track"));
  document.getElementById("ig-donut-title").textContent = clean(
    DATA.donutTitle,
    "Projects on track",
  );
  document.getElementById("ig-donut-note").textContent = clean(DATA.donutNote, "SHARE OF PORTFOLIO")
    .toUpperCase()
    .slice(0, 30);
  document.getElementById("ig-donut-cap").textContent = donutLabel;
  var donutNumEl = document.getElementById("ig-donut-num");
  var donutSvg = document.querySelector(".ig-donut");
  var RADIUS = 98;
  var CIRC = 2 * Math.PI * RADIUS;
  var segsG = document.getElementById("ig-donut-segs");
  var donutRefs = [];
  var cursor = 0;
  for (var sk = 0; sk < segs.length; sk++) {
    var segLen = (segs[sk].value / segTotal) * CIRC;
    var circle = svgEl(NS, "circle", {
      cx: 130,
      cy: 130,
      r: RADIUS,
      fill: "none",
      stroke: segs[sk].color,
      "stroke-width": 30,
      "stroke-dasharray": "0 " + CIRC,
      "stroke-dashoffset": (-cursor).toFixed(2),
    });
    segsG.appendChild(circle);
    donutRefs.push({ circle: circle, start: cursor, len: segLen });
    cursor += segLen;
  }

  var legendEl = document.getElementById("ig-legend");
  var legendRefs = segs.map(function (seg, idx) {
    var li = document.createElement("li");
    var dot = document.createElement("span");
    dot.className = "ig-legend-dot";
    dot.style.background = seg.color;
    var label = document.createElement("span");
    label.className = "ig-legend-label";
    label.textContent = seg.label.length > 15 ? seg.label.slice(0, 14) + "…" : seg.label;
    var value = document.createElement("span");
    value.className = "ig-legend-value";
    var pct = (seg.value / segTotal) * 100;
    var pd = Math.abs(pct - Math.round(pct)) > 0.05 ? 1 : 0;
    value.textContent = formatNumber(pct, pd) + "%";
    li.appendChild(dot);
    li.appendChild(label);
    li.appendChild(value);
    legendEl.appendChild(li);
    return li;
  });

  // ── Connectors (drawn through the gap between cards and panels) ──────────
  var panelsEl = document.querySelector(".ig-panels");
  var panelEls = Array.prototype.slice.call(document.querySelectorAll(".ig-panel"));
  var barsCard = document.querySelector(".ig-bars-card");
  var donutCard = document.querySelector(".ig-donut-card");
  var connPaths = [document.getElementById("ig-conn-1"), document.getElementById("ig-conn-2")];
  var connDots = [
    document.getElementById("ig-conn-start-1"),
    document.getElementById("ig-conn-end-1"),
    document.getElementById("ig-conn-start-2"),
    document.getElementById("ig-conn-end-2"),
  ];
  var connLens = [0, 0];
  var finalState = document.getElementById("ig-foot");
  document.getElementById("ig-source").textContent = clean(
    DATA.source,
    "Source: Imagineer Labs internal study, n=1,240 · Illustrative data",
  );
  (function setupConnectors() {
    if (cardEls.length < 3) {
      for (var c = 0; c < connPaths.length; c++) connPaths[c].style.display = "none";
      for (var d = 0; d < connDots.length; d++) connDots[d].style.display = "none";
      return;
    }
    var c1 = cardEls[0];
    var c3 = cardEls[2];
    var x1 = statsEl.offsetLeft + c1.offsetLeft + c1.offsetWidth / 2;
    var x3 = statsEl.offsetLeft + c3.offsetLeft + c3.offsetWidth / 2;
    var yTop = statsEl.offsetTop + statsEl.offsetHeight + 2;
    var pTop = panelsEl.offsetTop;
    var end1x = panelsEl.offsetLeft + barsCard.offsetLeft + barsCard.offsetWidth / 2 - 18;
    var end2x = panelsEl.offsetLeft + donutCard.offsetLeft + donutCard.offsetWidth / 2;
    var d1 =
      "M " +
      x1 +
      " " +
      yTop +
      " C " +
      x1 +
      " " +
      (yTop + 30) +
      ", " +
      (end1x - 120) +
      " " +
      (pTop - 16) +
      ", " +
      end1x +
      " " +
      (pTop - 4);
    var d2 =
      "M " +
      x3 +
      " " +
      yTop +
      " C " +
      x3 +
      " " +
      (yTop + 30) +
      ", " +
      (end2x + 80) +
      " " +
      (pTop - 16) +
      ", " +
      end2x +
      " " +
      (pTop - 4);
    connPaths[0].setAttribute("d", d1);
    connPaths[1].setAttribute("d", d2);
    connDots[0].setAttribute("cx", x1);
    connDots[0].setAttribute("cy", yTop);
    connDots[1].setAttribute("cx", end1x);
    connDots[1].setAttribute("cy", pTop - 4);
    connDots[2].setAttribute("cx", x3);
    connDots[2].setAttribute("cy", yTop);
    connDots[3].setAttribute("cx", end2x);
    connDots[3].setAttribute("cy", pTop - 4);
    for (var q = 0; q < 2; q++) {
      var len = 1;
      try {
        len = connPaths[q].getTotalLength() || 1;
      } catch (err) {
        len = 1;
      }
      connLens[q] = len;
      connPaths[q].style.strokeDasharray = len + " " + len;
      connPaths[q].style.strokeDashoffset = String(len);
    }
  })();

  var blobA = document.querySelector(".ig-blob-a");
  var blobB = document.querySelector(".ig-blob-b");

  // ── Per-frame render ──────────────────────────────────────────────────────
  S.onFrame(function (seconds, progress) {
    var t = Math.max(0, Number(seconds) || 0);
    var p = Math.max(0, Math.min(1, Number(progress) || 0));

    // Ambient background drift.
    if (blobA)
      blobA.style.transform =
        "translate3d(" +
        (Math.sin(t * 0.34) * 20).toFixed(2) +
        "px," +
        (Math.cos(t * 0.27) * 14).toFixed(2) +
        "px,0)";
    if (blobB)
      blobB.style.transform =
        "translate3d(" +
        (Math.cos(t * 0.3) * 18).toFixed(2) +
        "px," +
        (Math.sin(t * 0.24) * 12).toFixed(2) +
        "px,0)";

    // Header.
    var eKick = easeOutCubic(seg(p, 0.0, 0.07));
    var kicker = document.querySelector(".ig-kicker");
    kicker.style.opacity = String(eKick * 0.82);
    kicker.style.transform = "translateY(" + ((1 - eKick) * 14).toFixed(2) + "px)";
    var eTitle = easeOutCubic(seg(p, 0.02, 0.12));
    titleEl.style.opacity = String(eTitle);
    titleEl.style.transform = "translateY(" + ((1 - eTitle) * 26).toFixed(2) + "px)";
    var eSub = easeOutCubic(seg(p, 0.06, 0.16));
    if (SUBTITLE) {
      subEl.style.opacity = String(eSub);
      subEl.style.transform = "translateY(" + ((1 - eSub) * 18).toFixed(2) + "px)";
    }
    var eHeadRight = easeOutCubic(seg(p, 0.04, 0.14));
    var headRight = document.querySelector(".ig-head-right");
    headRight.style.opacity = String(eHeadRight * 0.95);

    // Stat cards.
    for (var c = 0; c < cardRefs.length; c++) {
      var ref = cardRefs[c];
      var enterStart = 0.06 + c * 0.035;
      var eIn = easeOutCubic(seg(p, enterStart, enterStart + 0.13));
      ref.card.style.opacity = String(clamp01(eIn * 1.5));
      ref.card.style.transform =
        "translateY(" +
        ((1 - eIn) * 42).toFixed(2) +
        "px) scale(" +
        (0.955 + 0.045 * eIn).toFixed(4) +
        ")";

      var countStart = 0.13 + c * 0.04;
      var eCount = easeOutCubic(seg(p, countStart, countStart + 0.18));
      var shown = ref.st.value * eCount;
      var text = formatNumber(shown, ref.st.decimals);
      if (text !== ref.last) {
        ref.number.textContent = text;
        ref.last = text;
      }

      var deltaStart = 0.28 + c * 0.035;
      var eDelta = easeOutBack(seg(p, deltaStart, deltaStart + 0.1));
      if (ref.st.delta) {
        ref.delta.style.opacity = String(clamp01(seg(p, deltaStart, deltaStart + 0.08) * 1.4));
        ref.delta.style.transform = "scale(" + (0.7 + 0.3 * eDelta).toFixed(4) + ")";
      }
    }

    // Connectors.
    var eConn = easeOutCubic(seg(p, 0.28, 0.42));
    for (var q = 0; q < 2; q++) {
      if (!connLens[q]) continue;
      connPaths[q].style.strokeDashoffset = String(connLens[q] * (1 - eConn));
    }
    var dotR = 6 * clamp01(seg(p, 0.27, 0.34) * 1.4);
    var endR = 6 * easeOutBack(seg(p, 0.38, 0.47));
    for (var d = 0; d < connDots.length; d++) {
      if (!connLens[0] && !connLens[1]) break;
      connDots[d].setAttribute("r", String(Math.max(0, d % 2 === 0 ? dotR : endR).toFixed(2)));
    }

    // Panels.
    for (var pi = 0; pi < panelEls.length; pi++) {
      var pStart = 0.24 + pi * 0.03;
      var ePanel = easeOutCubic(seg(p, pStart, pStart + 0.12));
      panelEls[pi].style.opacity = String(ePanel);
      panelEls[pi].style.transform = "translateY(" + ((1 - ePanel) * 38).toFixed(2) + "px)";
    }

    // Bars.
    for (var b = 0; b < barRefs.length; b++) {
      var bStart = 0.26 + b * 0.035;
      var eBar = easeOutCubic(seg(p, bStart, bStart + 0.2));
      var h = plotH * (barRefs[b].value / niceMax) * eBar;
      var y = baseY - h;
      barRefs[b].path.setAttribute("d", h > 0.4 ? barPath(barRefs[b].x, y, barW, h, 12) : "");
      barRefs[b].valueText.setAttribute("y", String(y - 12));
      barRefs[b].valueText.textContent =
        formatNumber(barRefs[b].value * eBar, barDecimals) + barUnit;
    }

    // Donut sweep + center counter.
    var eSweep = easeOutCubic(seg(p, 0.28, 0.62));
    var arc = eSweep * CIRC;
    var gap = donutRefs.length > 1 ? 5 : 0;
    for (var s = 0; s < donutRefs.length; s++) {
      var visible = Math.max(0, Math.min(arc - donutRefs[s].start, donutRefs[s].len - gap));
      donutRefs[s].circle.setAttribute(
        "stroke-dasharray",
        visible.toFixed(2) + " " + (CIRC - visible).toFixed(2),
      );
    }
    donutNumEl.textContent = formatNumber(donutValue * eSweep, donutDecimals) + "%";
    var hold = easeOutCubic(seg(p, 0.7, 0.86));
    var pulse = 1 + Math.sin(t * 2.1) * 0.014 * hold;
    donutSvg.style.transform = "scale(" + pulse.toFixed(4) + ")";

    // Legend.
    for (var l = 0; l < legendRefs.length; l++) {
      var lStart = 0.3 + l * 0.045;
      var eLegend = easeOutCubic(seg(p, lStart, lStart + 0.12));
      legendRefs[l].style.opacity = String(eLegend);
      legendRefs[l].style.transform = "translateX(" + ((1 - eLegend) * 20).toFixed(2) + "px)";
    }

    // Footer / source.
    var eFoot = easeOutCubic(seg(p, 0.54, 0.68));
    finalState.style.opacity = String(eFoot);
    finalState.style.transform = "translateY(" + ((1 - eFoot) * 10).toFixed(2) + "px)";
  });
})();
