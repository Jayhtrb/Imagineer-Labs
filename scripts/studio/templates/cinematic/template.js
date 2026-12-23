(function () {
  "use strict";
  var S = window.STUDIO;
  if (!S) return;
  var DEFAULTS = __STUDIO_DEFAULTS__;
  var DEF = DEFAULTS.data || {};
  var DATA = Object.assign({}, DEF, (S.spec && S.spec.data) || {});
  var TITLE =
    (S.spec && typeof S.spec.title === "string" && S.spec.title) || DEFAULTS.title || "First Light";
  var SUBTITLE =
    (S.spec && typeof S.spec.subtitle === "string" && S.spec.subtitle) || DEFAULTS.subtitle || "";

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
  function hash(n) {
    var v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return v - Math.floor(v);
  }
  function hexToRgb(hex) {
    var h = hex.replace("#", "");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function mixHex(a, b, t) {
    var A = hexToRgb(a);
    var B = hexToRgb(b);
    return (
      "rgb(" +
      Math.round(lerp(A[0], B[0], t)) +
      "," +
      Math.round(lerp(A[1], B[1], t)) +
      "," +
      Math.round(lerp(A[2], B[2], t)) +
      ")"
    );
  }

  var k = Math.min((S.width || 1920) / 1920, (S.height || 1080) / 1080);
  document.documentElement.style.setProperty("--k", String(k));
  var stage = document.querySelector(".cn-stage");

  // ── Copy ──────────────────────────────────────────────────────────────────
  var kickerText = clean(DATA.kicker, "AN IMAGINEER FILM");
  var lineText = clean(DATA.line, "Some mornings ask you to begin again.");
  var creditText = clean(DATA.credit, "IMAGINEER LABS");
  var creditSubText = clean(DATA.creditSub, "A BROWSER STUDIO FILM");
  var kickerEl = document.getElementById("cn-kicker");
  var titleEl = document.getElementById("cn-title");
  var ruleEl = document.getElementById("cn-rule");
  var subEl = document.getElementById("cn-sub");
  var act2Rule = document.getElementById("cn-act2-rule");
  var lineEl = document.getElementById("cn-line");
  var markEl = document.getElementById("cn-mark");
  var creditEl = document.getElementById("cn-credit");
  var creditSubEl = document.getElementById("cn-credit-sub");
  var flashEl = document.getElementById("cn-flash");
  var progressFill = document.getElementById("cn-progress-fill");

  kickerEl.textContent = kickerText.toUpperCase();
  titleEl.textContent = TITLE;
  lineEl.textContent = "“" + lineText + "”";
  creditEl.textContent = creditText.toUpperCase();
  creditSubEl.textContent = creditSubText.toUpperCase();
  if (SUBTITLE) {
    subEl.textContent = SUBTITLE;
  } else {
    subEl.style.display = "none";
  }

  // Fit the main title and quote inside the safe title area.
  (function fit() {
    var size = 138;
    titleEl.style.fontSize = size + "px";
    while (titleEl.offsetHeight > 300 && size > 86) {
      size -= 4;
      titleEl.style.fontSize = size + "px";
    }
    if (SUBTITLE) {
      var subSize = 25;
      subEl.style.fontSize = subSize + "px";
      while (subEl.offsetHeight > 90 && subSize > 17) {
        subSize -= 1;
        subEl.style.fontSize = subSize + "px";
      }
    }
    var lineSize = 68;
    lineEl.style.fontSize = lineSize + "px";
    while (lineEl.offsetHeight > 250 && lineSize > 40) {
      lineSize -= 2;
      lineEl.style.fontSize = lineSize + "px";
    }
    creditEl.style.fontSize = "54px";
    while (creditEl.offsetWidth > 1500)
      creditEl.style.fontSize = Math.max(28, parseFloat(creditEl.style.fontSize) - 2) + "px";
  })();

  // ── Twinkling stars (CSS-animated; deterministic because the runtime seeks them) ──
  var starLayer = document.getElementById("cn-stars");
  for (var s = 0; s < 74; s++) {
    var star = document.createElement("span");
    star.className = "cn-star";
    var starSize = 1 + hash(s * 5 + 3) * 2.2;
    star.style.left = (hash(s * 3 + 1) * 1920).toFixed(1) + "px";
    star.style.top = (hash(s * 7 + 2) * 640).toFixed(1) + "px";
    star.style.width = starSize.toFixed(1) + "px";
    star.style.height = starSize.toFixed(1) + "px";
    star.style.animationDuration = (2.2 + hash(s * 11 + 4) * 2.6).toFixed(2) + "s";
    star.style.animationDelay = (-hash(s * 13 + 5) * 4).toFixed(2) + "s";
    starLayer.appendChild(star);
  }

  // ── Drifting cloud streaks ────────────────────────────────────────────────
  var cloudLayer = document.getElementById("cn-clouds");
  var cloudDefs = [
    { y: 150, w: 780, h: 56, base: 1080, speed: 15, alpha: 0.5, phase: 0 },
    { y: 256, w: 560, h: 42, base: 1500, speed: 21, alpha: 0.4, phase: 1.3 },
    { y: 340, w: 920, h: 62, base: 1420, speed: 11, alpha: 0.34, phase: 2.4 },
    { y: 198, w: 420, h: 34, base: 1020, speed: 25, alpha: 0.4, phase: 3.1 },
    { y: 430, w: 660, h: 44, base: 1720, speed: 17, alpha: 0.28, phase: 4.2 },
  ];
  var clouds = cloudDefs.map(function (def) {
    var el = document.createElement("div");
    el.className = "cn-cloud";
    el.style.width = def.w + "px";
    el.style.height = def.h + "px";
    cloudLayer.appendChild(el);
    return { el: el, def: def };
  });

  // ── Elements ──────────────────────────────────────────────────────────────
  var rig = document.getElementById("cn-rig");
  var sunWrap = document.getElementById("cn-sun-wrap");
  var rays = document.getElementById("cn-rays");
  var glow = document.getElementById("cn-glow");
  var birdsG = document.getElementById("cn-birds-g");
  var haze = document.getElementById("cn-haze");

  var SKY_EARLY = ["#070720", "#171044", "#3b1e5e", "#7e2f63", "#c9565c"];
  var SKY_LATE = ["#1d2c6b", "#4e3d8c", "#c25a6e", "#ff8a5c", "#ffd28a"];

  S.onFrame(function (seconds, progress) {
    var t = Math.max(0, Number(seconds) || 0);
    var p = Math.max(0, Math.min(1, Number(progress) || 0));
    var warm = easeInOutCubic(seg(p, 0.02, 0.62));

    // Sky warms up as the sun climbs.
    for (var c = 0; c < 5; c++) {
      stage.style.setProperty("--sky-" + (c + 1), mixHex(SKY_EARLY[c], SKY_LATE[c], warm));
    }
    starLayer.style.opacity = String(clamp01(1 - warm * 0.94) * 0.96);

    // Camera: slow push-in with pan and a breath of rotation.
    var push = easeInOutCubic(seg(p, 0, 0.96));
    var panE = easeInOutCubic(seg(p, 0, 1));
    var panX = lerp(-46, 46, panE) + Math.sin(t * 0.22) * 10;
    var panY = lerp(10, -16, push) + Math.cos(t * 0.18) * 5;
    var camZ = lerp(-120, 140, push);
    var rotY = lerp(-1.8, 1.8, push) + Math.sin(t * 0.16) * 0.5;
    var rotX = lerp(0.6, -0.5, push) + Math.cos(t * 0.2) * 0.25;
    rig.style.transform =
      "translate3d(" +
      panX.toFixed(2) +
      "px," +
      panY.toFixed(2) +
      "px," +
      camZ.toFixed(2) +
      "px) " +
      "rotateY(" +
      rotY.toFixed(3) +
      "deg) rotateX(" +
      rotX.toFixed(3) +
      "deg)";

    // Sun: rises from behind the far ridge.
    var rise = easeInOutCubic(seg(p, 0.02, 0.78));
    var sunX = 1170 - panX * 0.35 + Math.sin(t * 0.2) * 14;
    var sunY = lerp(800, 548, rise) + Math.sin(t * 0.3) * 5;
    sunWrap.style.transform = "translate3d(" + sunX.toFixed(2) + "px," + sunY.toFixed(2) + "px,0)";
    sunWrap.style.opacity = String(clamp01(seg(p, 0, 0.05) * 1.3));
    glow.style.opacity = String(0.58 + 0.36 * warm);
    rays.style.opacity = String((0.2 + 0.32 * warm) * (0.8 + 0.2 * Math.sin(t * 0.8)));
    rays.style.transform =
      "rotate(" + (t * 2.4).toFixed(2) + "deg) scale(" + (0.92 + 0.16 * rise).toFixed(3) + ")";

    // Clouds drift across the sky.
    for (var cl = 0; cl < clouds.length; cl++) {
      var cloud = clouds[cl];
      var def = cloud.def;
      var span = 1920 + def.w + 400;
      var x = ((((def.base + t * def.speed) % span) + span) % span) - def.w - 200;
      var y = def.y + Math.sin(t * 0.25 + def.phase) * 6;
      cloud.el.style.transform = "translate3d(" + x.toFixed(2) + "px," + y.toFixed(2) + "px,0)";
      cloud.el.style.opacity = String(def.alpha * (0.7 + 0.3 * warm));
    }

    // Birds cross the sky.
    birdsG.setAttribute(
      "transform",
      "translate(" +
        (960 + t * 24 - panX * 0.4).toFixed(2) +
        " " +
        (300 + Math.sin(t * 0.5) * 8).toFixed(2) +
        ")",
    );
    birdsG.setAttribute("opacity", (easeOutCubic(seg(p, 0.2, 0.34)) * 0.86).toFixed(3));

    haze.style.opacity = String(0.24 + 0.38 * warm);

    // ── Titles ──────────────────────────────────────────────────────────────
    // Act 1: main title.
    var out1 = easeInOutCubic(seg(p, 0.4, 0.47));
    var eK = easeOutCubic(seg(p, 0.04, 0.15));
    kickerEl.style.opacity = String(eK * (1 - out1));
    kickerEl.style.letterSpacing = lerp(0.56, 0.42, eK).toFixed(3) + "em";
    kickerEl.style.textIndent = lerp(0.56, 0.42, eK).toFixed(3) + "em";
    kickerEl.style.transform = "translate3d(0," + ((1 - eK) * 12 - out1 * 22).toFixed(2) + "px,0)";

    var eT = easeOutCubic(seg(p, 0.06, 0.22));
    titleEl.style.opacity = String(eT * (1 - out1));
    titleEl.style.transform =
      "translate3d(0," +
      ((1 - eT) * 42 - out1 * 28).toFixed(2) +
      "px,0) scale(" +
      (1.05 - 0.05 * eT).toFixed(4) +
      ")";
    titleEl.style.filter = "blur(" + ((1 - eT) * 10 + out1 * 6).toFixed(2) + "px)";

    var eR = easeOutCubic(seg(p, 0.14, 0.3));
    ruleEl.style.transform = "scaleX(" + (eR * (1 - out1)).toFixed(4) + ")";
    ruleEl.style.opacity = String(1 - out1 * 0.8);

    var eS = easeOutCubic(seg(p, 0.16, 0.3));
    if (SUBTITLE) {
      subEl.style.opacity = String(eS * (1 - out1));
      subEl.style.transform = "translate3d(0," + ((1 - eS) * 18 - out1 * 20).toFixed(2) + "px,0)";
    }

    // Act 2: statement.
    var eA2 = easeOutCubic(seg(p, 0.5, 0.61));
    var out2 = easeInOutCubic(seg(p, 0.78, 0.85));
    act2Rule.style.opacity = String(eA2 * (1 - out2));
    lineEl.style.opacity = String(eA2 * (1 - out2));
    lineEl.style.transform = "translate3d(0," + ((1 - eA2) * 28 - out2 * 20).toFixed(2) + "px,0)";
    lineEl.style.filter = "blur(" + ((1 - eA2) * 9 + out2 * 5).toFixed(2) + "px)";

    // Act 3: end card.
    var eA3 = easeOutCubic(seg(p, 0.86, 0.95));
    markEl.style.opacity = String(eA3);
    markEl.style.transform = "scale(" + (0.6 + 0.4 * eA3).toFixed(4) + ")";
    creditEl.style.opacity = String(eA3);
    creditEl.style.transform = "translate3d(0," + ((1 - eA3) * 18).toFixed(2) + "px,0)";
    var eC = easeOutCubic(seg(p, 0.9, 0.98));
    creditSubEl.style.opacity = String(eC);
    creditSubEl.style.transform = "translate3d(0," + ((1 - eC) * 12).toFixed(2) + "px,0)";

    // Warm flash on the act change.
    var flash = Math.sin(Math.PI * seg(p, 0.4, 0.54));
    flashEl.style.opacity = String(Math.max(0, flash) * 0.62);

    progressFill.style.width = (p * 100).toFixed(2) + "%";
  });
})();
