(function () {
  "use strict";
  var S = window.STUDIO;
  if (!S) return;
  var DEFAULTS = __STUDIO_DEFAULTS__;
  var DATA = Object.assign({}, DEFAULTS.data || {}, (S.spec && S.spec.data) || {});
  var TITLE =
    (S.spec && typeof S.spec.title === "string" && S.spec.title) ||
    DEFAULTS.title ||
    "Make it move";
  var SUBTITLE =
    (S.spec && typeof S.spec.subtitle === "string" && S.spec.subtitle) ||
    DEFAULTS.subtitle ||
    "Ideas land when they move.";
  var D = Math.max(0.5, Number(S.duration) || 6);

  function clean(value, fallback) {
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
  }

  // Adaptive 1920x1080 stage (letterboxed on non-16:9 frames).
  var k = Math.min((S.width || 1920) / 1920, (S.height || 1080) / 1080);
  document.documentElement.style.setProperty("--k", String(k));

  // ── Copy: big words come from title words when the title has 3+ words,
  // otherwise from data.words, otherwise the designed defaults. ─────────────
  var defaultWords = ["Make", "It", "Move"];
  var titleWords = String(TITLE)
    .replace(/[.,!?;:]+$/g, "")
    .split(/\s+/)
    .filter(Boolean);
  var words;
  if (Array.isArray(DATA.words) && DATA.words.length) {
    words = DATA.words
      .slice(0, 3)
      .map(function (w) {
        return clean(String(w), "");
      })
      .filter(Boolean);
  }
  if (!words || !words.length) {
    words = titleWords.length >= 3 ? titleWords.slice(0, 3) : defaultWords.slice();
  }
  while (words.length < 3) words.push(defaultWords[words.length]);

  var kicker = clean(DATA.kicker, "IMAGINEER STUDIO — VOL. 01");
  var statement = clean(SUBTITLE, "Ideas land when they move.");
  var footnote = clean(DATA.footnote, "BROWSER STUDIO — 2026");
  var tickerUnit = clean(DATA.ticker, words.join(" ") + " — IMAGINEER STUDIO — ");

  var w1 = document.getElementById("kt-w1");
  var w2 = document.getElementById("kt-w2");
  var w3 = document.getElementById("kt-w3");
  w1.textContent = words[0];
  w2.textContent = words[1];
  w3.textContent = words[2];
  document.getElementById("kt-kicker").textContent = kicker;
  document.getElementById("kt-footnote").textContent = footnote;
  var statementEl = document.getElementById("kt-statement");
  statementEl.textContent = statement;
  // Long statements shrink to fit the 1420px bar (padding + arrow reserve ~112px).
  var statementBar = statementEl.parentElement;
  var statementSize = 40;
  statementBar.style.fontSize = statementSize + "px";
  while (statementEl.offsetWidth + 120 > 1420 && statementSize > 22) {
    statementSize -= 2;
    statementBar.style.fontSize = statementSize + "px";
  }

  // Fit each word inside the safe column (the sunburst begins around x=1500).
  function fitWord(el, startSize, maxWidth) {
    var size = startSize;
    el.style.fontSize = size + "px";
    while (el.offsetWidth > maxWidth && size > 84) {
      size -= 4;
      el.style.fontSize = size + "px";
    }
  }
  fitWord(w1, 228, 1330);
  fitWord(w2, 286, 1330);
  fitWord(w3, 228, 1330);

  var tickerA = document.getElementById("kt-ticker-a");
  var tickerB = document.getElementById("kt-ticker-b");
  var repeats = "";
  for (var r = 0; r < 4; r++) repeats += tickerUnit + "   ";
  tickerA.textContent = repeats;
  tickerB.textContent = repeats;

  // ── GSAP timeline (paused; the STUDIO runtime seeks it every frame) ───────
  if (!window.gsap || typeof window.gsap.timeline !== "function") return;
  var gsap = window.gsap;
  if (gsap.ticker && typeof gsap.ticker.lagSmoothing === "function") gsap.ticker.lagSmoothing(0);

  var tl = gsap.timeline({ paused: true, defaults: { ease: "power3.out" } });
  var u = D;

  // Ambient rotation across the whole scene.
  tl.fromTo(".kt-sun", { rotation: -70 }, { rotation: 70, duration: u, ease: "none" }, 0);
  tl.to(".kt-ticker-track", { xPercent: -50, duration: u, ease: "none" }, 0);

  // Opening: kicker + side rule.
  tl.fromTo(
    ".kt-kicker",
    { y: 18, opacity: 0 },
    { y: 0, opacity: 1, duration: 0.16 * u, ease: "power2.out" },
    0.015 * u,
  );
  tl.fromTo(
    ".kt-side-rule",
    { scaleY: 0 },
    { scaleY: 1, duration: 0.46 * u, ease: "power2.inOut" },
    0.04 * u,
  );
  tl.fromTo(
    ".kt-ticker",
    { opacity: 0 },
    { opacity: 1, duration: 0.12 * u, ease: "power1.out" },
    0,
  );

  // Words arrive one after another, staggered like a headline slamming in.
  tl.fromTo(
    ".kt-line-1 .kt-word",
    { yPercent: 128, rotation: 4, opacity: 0 },
    { yPercent: 0, rotation: 0, opacity: 1, duration: 0.26 * u, ease: "power4.out" },
    0.02 * u,
  );
  tl.fromTo(
    ".kt-line-2 .kt-word",
    { yPercent: 128, rotation: -5, opacity: 0 },
    { yPercent: 0, rotation: 0, opacity: 1, duration: 0.28 * u, ease: "power4.out" },
    0.095 * u,
  );
  tl.fromTo(
    ".kt-line-3 .kt-word",
    { yPercent: 128, rotation: 3, opacity: 0 },
    { yPercent: 0, rotation: 0, opacity: 1, duration: 0.28 * u, ease: "power4.out" },
    0.17 * u,
  );

  // Accent bar, sunburst, ring.
  tl.fromTo(
    ".kt-bar",
    { scaleX: 0 },
    { scaleX: 1, duration: 0.3 * u, ease: "power3.inOut" },
    0.16 * u,
  );
  tl.fromTo(
    ".kt-sun",
    { scale: 0, opacity: 0 },
    { scale: 1, opacity: 1, duration: 0.4 * u, ease: "back.out(1.7)" },
    0.22 * u,
  );
  tl.fromTo(
    ".kt-ring",
    { scale: 0, opacity: 0 },
    { scale: 1, opacity: 1, duration: 0.36 * u, ease: "back.out(1.5)" },
    0.33 * u,
  );

  // Statement bar slides up, then its arrow nudges in.
  tl.fromTo(
    ".kt-statement",
    { yPercent: 140, opacity: 0 },
    { yPercent: 0, opacity: 1, duration: 0.28 * u, ease: "power3.out" },
    0.38 * u,
  );
  tl.fromTo(
    ".kt-arrow",
    { x: -16, opacity: 0 },
    { x: 0, opacity: 1, duration: 0.18 * u },
    0.52 * u,
  );
  tl.fromTo(
    ".kt-footnote",
    { opacity: 0, y: 12 },
    { opacity: 1, y: 0, duration: 0.18 * u },
    0.46 * u,
  );

  // Pin the timeline to the full scene duration so seeking past the last tween
  // holds the finished poster frame.
  tl.to({}, { duration: u }, 0);

  window.__timelines = window.__timelines || {};
  window.__timelines.main = tl;
})();
