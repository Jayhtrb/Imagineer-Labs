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
    "A world in motion";
  var SUBTITLE =
    (S.spec && typeof S.spec.subtitle === "string" && S.spec.subtitle) || DEFAULTS.subtitle || "";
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
  function easeInOutCubic(x) {
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
  function hash(n) {
    var v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return v - Math.floor(v);
  }

  var k = Math.min(W / 1920, H / 1080);
  document.documentElement.style.setProperty("--k", String(k));

  // ── Overlay (shared by WebGL and the Canvas2D fallback) ───────────────────
  var kickerEl = document.querySelector(".th-kicker");
  var titleEl = document.getElementById("th-title");
  var subEl = document.getElementById("th-sub");
  var badgeEl = document.querySelector(".th-badge");
  var badgeDot = document.querySelector(".th-badge-dot");
  var footEl = document.querySelector(".th-foot");
  var frameEls = Array.prototype.slice.call(document.querySelectorAll(".th-frame"));
  var progressFill = document.getElementById("th-progress-fill");

  document.getElementById("th-kicker").textContent = clean(
    DATA.kicker,
    "THREE.JS — REAL-TIME 3D",
  ).toUpperCase();
  document.getElementById("th-badge").textContent = clean(
    DATA.badge,
    "WEBGL — LIVE SCENE",
  ).toUpperCase();
  document.getElementById("th-caption").textContent = clean(
    DATA.caption,
    "CAMERA DOLLY / 42° LENS",
  ).toUpperCase();
  document.getElementById("th-footnote").textContent = clean(
    DATA.footnote,
    "IMAGINEER LABS — BROWSER STUDIO",
  ).toUpperCase();

  titleEl.textContent = TITLE;
  (function fitTitle() {
    var size = 92;
    titleEl.style.fontSize = size + "px";
    while (titleEl.offsetHeight > 196 && size > 52) {
      size -= 3;
      titleEl.style.fontSize = size + "px";
    }
  })();
  if (SUBTITLE) {
    subEl.textContent = SUBTITLE;
    var subSize = 28;
    subEl.style.fontSize = subSize + "px";
    while (subEl.offsetHeight > 80 && subSize > 18) {
      subSize -= 1;
      subEl.style.fontSize = subSize + "px";
    }
  } else {
    subEl.style.display = "none";
  }

  function updateOverlay(t, p) {
    var eK = easeOutCubic(seg(p, 0.01, 0.08));
    kickerEl.style.opacity = String(eK);
    kickerEl.style.transform = "translateY(" + ((1 - eK) * 14).toFixed(2) + "px)";
    var eT = easeOutCubic(seg(p, 0.03, 0.16));
    titleEl.style.opacity = String(eT);
    titleEl.style.transform = "translateY(" + ((1 - eT) * 34).toFixed(2) + "px)";
    var eS = easeOutCubic(seg(p, 0.08, 0.2));
    if (SUBTITLE) {
      subEl.style.opacity = String(eS);
      subEl.style.transform = "translateY(" + ((1 - eS) * 20).toFixed(2) + "px)";
    }
    badgeEl.style.opacity = String(easeOutCubic(seg(p, 0.1, 0.2)));
    badgeDot.style.opacity = String(0.55 + 0.45 * Math.sin(t * 4.2));
    footEl.style.opacity = String(easeOutCubic(seg(p, 0.46, 0.6)));
    for (var f = 0; f < frameEls.length; f++)
      frameEls[f].style.opacity = String(easeOutCubic(seg(p, 0.08, 0.24)));
    progressFill.style.width = (p * 100).toFixed(2) + "%";
  }

  // ── WebGL scene ───────────────────────────────────────────────────────────
  function tryBootWebgl() {
    var T = window.THREE;
    if (!T || typeof T.WebGLRenderer !== "function") return null;
    var canvas = document.createElement("canvas");
    var attrs = {
      antialias: true,
      alpha: false,
      depth: true,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: true,
    };
    var gl = null;
    try {
      gl = canvas.getContext("webgl2", attrs) || canvas.getContext("webgl", attrs);
    } catch (err) {
      gl = null;
    }
    if (!gl) return null;

    var renderer = new T.WebGLRenderer({
      canvas: canvas,
      context: gl,
      antialias: true,
      alpha: false,
    });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    if (T.SRGBColorSpace !== undefined) renderer.outputColorSpace = T.SRGBColorSpace;
    if (T.ACESFilmicToneMapping !== undefined) {
      renderer.toneMapping = T.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;
    }

    var scene = new T.Scene();
    scene.background = new T.Color(0x0a0f24);
    scene.fog = new T.FogExp2(0x0a0f24, 0.034);
    var camera = new T.PerspectiveCamera(42, W / H, 0.1, 140);

    // Lights.
    scene.add(new T.HemisphereLight(0x9fc4ff, 0x1a1030, 1.35));
    var keyLight = new T.DirectionalLight(0xffffff, 2.6);
    keyLight.position.set(5, 7, 6);
    scene.add(keyLight);
    var rimLight = new T.DirectionalLight(0x35d6e8, 1.7);
    rimLight.position.set(-6, 2, -5);
    scene.add(rimLight);
    var coralPoint = new T.PointLight(0xff6b4a, 60, 22, 2);
    coralPoint.position.set(-3.6, 1.6, 3.2);
    scene.add(coralPoint);
    var cyanPoint = new T.PointLight(0x35d6e8, 45, 22, 2);
    cyanPoint.position.set(3.6, 0.6, -2);
    scene.add(cyanPoint);

    var world = new T.Group();
    scene.add(world);

    var matCoral = new T.MeshStandardMaterial({
      color: 0xff6b4a,
      flatShading: true,
      roughness: 0.38,
      metalness: 0.18,
    });
    var matCyan = new T.MeshStandardMaterial({
      color: 0x35d6e8,
      flatShading: true,
      roughness: 0.3,
      metalness: 0.25,
    });
    var matLime = new T.MeshStandardMaterial({
      color: 0xc6ff4a,
      flatShading: true,
      roughness: 0.45,
      metalness: 0.1,
    });
    var matViolet = new T.MeshStandardMaterial({
      color: 0x8b6cff,
      flatShading: true,
      roughness: 0.35,
      metalness: 0.2,
    });
    var matCream = new T.MeshStandardMaterial({
      color: 0xf6f3ec,
      flatShading: true,
      roughness: 0.6,
      metalness: 0.05,
    });

    // Hero icosahedron + wireframe shell.
    var core = new T.Mesh(new T.IcosahedronGeometry(1.55, 0), matCoral);
    core.position.set(0, 0.15, 0);
    world.add(core);
    var shell = new T.LineSegments(
      new T.EdgesGeometry(new T.IcosahedronGeometry(1.96, 0)),
      new T.LineBasicMaterial({ color: 0xffd6c9, transparent: true, opacity: 0.3 }),
    );
    shell.position.copy(core.position);
    world.add(shell);

    // Supporting low-poly cast.
    var torus = new T.Mesh(new T.TorusGeometry(0.72, 0.25, 10, 26), matCyan);
    torus.position.set(-3.05, 0.9, -0.8);
    world.add(torus);
    var octa = new T.Mesh(new T.OctahedronGeometry(0.82, 0), matLime);
    octa.position.set(2.95, 0.35, -0.3);
    world.add(octa);
    var dodeca = new T.Mesh(new T.DodecahedronGeometry(0.72, 0), matViolet);
    dodeca.position.set(2.1, 1.65, -2.2);
    world.add(dodeca);
    var pebble = new T.Mesh(new T.IcosahedronGeometry(0.34, 0), matCream);
    pebble.position.set(-2.2, -0.7, 1.0);
    world.add(pebble);

    // Orbit rings.
    function addRing(radius, color, opacity, tiltX, tiltZ) {
      var ringMesh = new T.Mesh(
        new T.TorusGeometry(radius, 0.012, 6, 96),
        new T.MeshBasicMaterial({ color: color, transparent: true, opacity: opacity }),
      );
      ringMesh.rotation.x = Math.PI / 2 + tiltX;
      ringMesh.rotation.z = tiltZ;
      world.add(ringMesh);
    }
    addRing(3.35, 0x35d6e8, 0.34, 0.12, 0.25);
    addRing(4.1, 0x8b6cff, 0.26, -0.1, -0.35);
    addRing(2.6, 0xff6b4a, 0.22, 0.2, 0.1);

    // Orbiting shards.
    var satellites = [];
    var satelliteMats = [matCoral, matCyan, matLime, matViolet];
    for (var i = 0; i < 9; i++) {
      var sGeo =
        i % 3 === 0
          ? new T.OctahedronGeometry(0.17, 0)
          : i % 3 === 1
            ? new T.TetrahedronGeometry(0.2, 0)
            : new T.IcosahedronGeometry(0.15, 0);
      var sm = new T.Mesh(sGeo, satelliteMats[i % satelliteMats.length]);
      sm.userData = {
        angle: (i / 9) * Math.PI * 2,
        radius: 3.25 + (i % 3) * 0.48,
        speed: 0.28 + (i % 4) * 0.07,
        height: Math.sin(i * 1.7) * 0.85,
        phase: i * 1.3,
      };
      world.add(sm);
      satellites.push(sm);
    }

    // Neon floor grid.
    var grid = new T.GridHelper(34, 28, 0x5a78ff, 0x1c2c68);
    grid.position.y = -2.15;
    if (grid.material) {
      grid.material.transparent = true;
      grid.material.opacity = 0.6;
    }
    world.add(grid);

    // Starfield.
    var starCount = 420;
    var starPositions = new Float32Array(starCount * 3);
    for (var s = 0; s < starCount; s++) {
      var theta = hash(s * 3 + 2) * Math.PI * 2;
      var radius = 9 + hash(s * 7 + 3) * 15;
      starPositions[s * 3] = Math.cos(theta) * radius;
      starPositions[s * 3 + 1] = (hash(s * 11 + 4) - 0.35) * 14;
      starPositions[s * 3 + 2] = Math.sin(theta) * radius - 4;
    }
    var starGeo = new T.BufferGeometry();
    starGeo.setAttribute("position", new T.BufferAttribute(starPositions, 3));
    var stars = new T.Points(
      starGeo,
      new T.PointsMaterial({
        color: 0xbcd0ff,
        size: 0.06,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    );
    scene.add(stars);

    // Expose to the page.
    var view = document.getElementById("th-view");
    view.appendChild(canvas);

    return function renderWebgl(t, p) {
      // Camera push-in across the scene, with a gentle drift.
      var dolly = easeInOutCubic(seg(p, 0, 0.94));
      camera.position.set(
        Math.sin(t * 0.26) * 0.7 + (p - 0.5) * 0.9,
        1.6 + Math.sin(t * 0.34) * 0.22 - 0.25 * dolly,
        10.6 - 2.7 * dolly,
      );
      camera.lookAt(0, 0.1, 0);
      camera.updateProjectionMatrix();

      world.rotation.y = t * 0.16;
      var bounce = Math.sin(t * 1.2) * 0.12;
      core.rotation.x = t * 0.35;
      core.rotation.y = t * 0.5;
      core.position.y = 0.15 + bounce;
      shell.rotation.x = -t * 0.22;
      shell.rotation.y = -t * 0.3;
      shell.position.y = core.position.y;
      torus.rotation.x = t * 0.7;
      torus.rotation.y = t * 0.45;
      torus.position.y = 0.9 + Math.sin(t * 0.9 + 1) * 0.18;
      octa.rotation.x = t * 0.6;
      octa.rotation.y = -t * 0.8;
      octa.position.y = 0.35 + Math.sin(t * 1.1 + 2) * 0.22;
      dodeca.rotation.x = -t * 0.5;
      dodeca.rotation.y = t * 0.55;
      dodeca.position.y = 1.65 + Math.sin(t * 0.8 + 3) * 0.2;
      pebble.rotation.x = t * 0.6;
      pebble.rotation.y = t;
      pebble.position.y = -0.7 + Math.sin(t * 1.4) * 0.2;
      for (var j = 0; j < satellites.length; j++) {
        var sat = satellites[j];
        var ud = sat.userData;
        var a = ud.angle + t * ud.speed;
        sat.position.set(
          Math.cos(a) * ud.radius,
          ud.height + Math.sin(t * 0.9 + ud.phase) * 0.28,
          Math.sin(a) * ud.radius,
        );
        sat.rotation.x = t * 0.8 + ud.phase;
        sat.rotation.y = t * 0.6 + ud.phase;
      }
      stars.rotation.y = t * 0.006;
      renderer.render(scene, camera);
    };
  }

  // ── Canvas2D fallback (same palette + composition, no WebGL needed) ───────
  function setupFallback() {
    var view = document.getElementById("th-view");
    var fb = document.getElementById("th-fallback");
    view.style.display = "none";
    fb.style.display = "block";
    fb.width = W;
    fb.height = H;
    var fctx = fb.getContext("2d");

    var stars = [];
    for (var i = 0; i < 130; i++) {
      stars.push({
        x: hash(i * 3 + 11) * 1920,
        y: hash(i * 7 + 12) * 860,
        r: 0.8 + hash(i * 11 + 13) * 1.6,
        phase: i * 0.7,
        speed: 0.5 + hash(i * 13 + 14) * 1.2,
      });
    }

    function poly(cx, cy, radius, sides, rotation) {
      fctx.beginPath();
      for (var s = 0; s < sides; s++) {
        var a = rotation + (s / sides) * Math.PI * 2 - Math.PI / 2;
        var px = cx + Math.cos(a) * radius;
        var py = cy + Math.sin(a) * radius;
        if (s === 0) fctx.moveTo(px, py);
        else fctx.lineTo(px, py);
      }
      fctx.closePath();
    }
    function radial(cx, cy, radius, rgb, alpha) {
      var g = fctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      g.addColorStop(0, "rgba(" + rgb + "," + alpha + ")");
      g.addColorStop(1, "rgba(" + rgb + ",0)");
      fctx.fillStyle = g;
      fctx.beginPath();
      fctx.arc(cx, cy, radius, 0, Math.PI * 2);
      fctx.fill();
    }

    var orbitParams = [
      { rx: 520, ry: 165, tilt: -0.28 },
      { rx: 420, ry: 130, tilt: 0.42 },
      { rx: 300, ry: 92, tilt: -0.62 },
    ];
    var shapes = [
      { color: "#35d6e8", orbit: 0, speed: 0.52, phase: 0.4, size: 40, sides: 6 },
      { color: "#c6ff4a", orbit: 1, speed: 0.68, phase: 2.1, size: 34, sides: 3 },
      { color: "#8b6cff", orbit: 2, speed: 0.85, phase: 4.0, size: 36, sides: 4 },
      { color: "#ff6b4a", orbit: 1, speed: 0.5, phase: 5.2, size: 26, sides: 5 },
      { color: "#f6f3ec", orbit: 0, speed: 0.6, phase: 3.3, size: 18, sides: 6 },
    ];

    return function drawFallback(t, p) {
      var kk = Math.min(W / 1920, H / 1080);
      var ox = (W - 1920 * kk) / 2;
      var oy = (H - 1080 * kk) / 2;
      fctx.setTransform(1, 0, 0, 1, 0, 0);
      var bg = fctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#080d20");
      bg.addColorStop(1, "#131b45");
      fctx.fillStyle = bg;
      fctx.fillRect(0, 0, W, H);
      fctx.setTransform(kk, 0, 0, kk, ox, oy);

      radial(960 + Math.sin(t * 0.3) * 24, 520 + Math.cos(t * 0.25) * 16, 580, "53,214,232", 0.2);

      // Stars.
      for (var s = 0; s < stars.length; s++) {
        var st = stars[s];
        var sa = 0.18 + 0.36 * (0.5 + 0.5 * Math.sin(t * st.speed + st.phase));
        fctx.fillStyle = "rgba(188,208,255," + sa.toFixed(3) + ")";
        fctx.beginPath();
        fctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
        fctx.fill();
      }

      // Perspective floor grid.
      fctx.save();
      fctx.strokeStyle = "rgba(90,120,255,0.32)";
      fctx.lineWidth = 1.3;
      for (var gi = 0; gi < 9; gi++) {
        var gy = 642 + Math.pow(gi / 8, 1.8) * 470;
        fctx.beginPath();
        fctx.moveTo(0, gy);
        fctx.lineTo(1920, gy);
        fctx.stroke();
      }
      for (var gj = -9; gj <= 9; gj++) {
        fctx.beginPath();
        fctx.moveTo(960 + gj * 16, 642);
        fctx.lineTo(960 + gj * 215, 1112);
        fctx.stroke();
      }
      fctx.restore();

      // Orbit ellipses.
      fctx.save();
      fctx.lineWidth = 1.6;
      var lineColors = ["rgba(53,214,232,0.34)", "rgba(139,108,255,0.3)", "rgba(255,107,74,0.26)"];
      for (var o = 0; o < orbitParams.length; o++) {
        fctx.strokeStyle = lineColors[o];
        fctx.beginPath();
        fctx.ellipse(
          960,
          500,
          orbitParams[o].rx,
          orbitParams[o].ry,
          orbitParams[o].tilt,
          0,
          Math.PI * 2,
        );
        fctx.stroke();
      }
      fctx.restore();

      // Orbiting low-poly shapes.
      for (var sh = 0; sh < shapes.length; sh++) {
        var shape = shapes[sh];
        var op = orbitParams[shape.orbit];
        var ang = t * shape.speed + shape.phase;
        var lx = op.rx * Math.cos(ang);
        var ly = op.ry * Math.sin(ang);
        var sx = 960 + lx * Math.cos(op.tilt) - ly * Math.sin(op.tilt);
        var sy = 500 + lx * Math.sin(op.tilt) + ly * Math.cos(op.tilt);
        fctx.save();
        fctx.translate(sx, sy);
        radial(0, 0, shape.size * 2.4, "246,243,236", 0.1);
        fctx.rotate(t * 0.8 + shape.phase * 0.7);
        fctx.fillStyle = shape.color;
        poly(0, 0, shape.size, shape.sides, 0);
        fctx.fill();
        fctx.strokeStyle = "rgba(246,243,236,0.35)";
        fctx.lineWidth = 1.4;
        poly(0, 0, shape.size * 1.28, shape.sides, 0.3);
        fctx.stroke();
        fctx.restore();
      }

      // Central crystal.
      var cx = 960 + Math.sin(t * 0.3) * 18;
      var cy = 500 + Math.sin(t * 0.5) * 12;
      radial(cx, cy, 300, "255,107,74", 0.2);
      radial(cx, cy, 150, "53,214,232", 0.24);
      fctx.save();
      fctx.translate(cx, cy);
      fctx.rotate(t * 0.32);
      poly(0, 0, 138, 6, 0);
      fctx.fillStyle = "#ff6b4a";
      fctx.fill();
      fctx.beginPath();
      fctx.moveTo(0, -138);
      fctx.lineTo(120, 68);
      fctx.lineTo(-120, 68);
      fctx.closePath();
      fctx.fillStyle = "rgba(255,214,201,0.46)";
      fctx.fill();
      fctx.strokeStyle = "rgba(246,243,236,0.85)";
      fctx.lineWidth = 2.4;
      poly(0, 0, 138, 6, 0);
      fctx.stroke();
      fctx.rotate(-t * 0.8);
      poly(0, 0, 62, 3, -Math.PI / 2);
      fctx.strokeStyle = "rgba(53,214,232,0.92)";
      fctx.lineWidth = 2.2;
      fctx.stroke();
      fctx.rotate(t * 0.45);
      poly(0, 0, 30, 6, 0);
      fctx.strokeStyle = "rgba(246,243,236,0.5)";
      fctx.lineWidth = 1.5;
      fctx.stroke();
      radial(0, 0, 54, "246,243,236", 0.9);
      fctx.fillStyle = "#f6f3ec";
      fctx.beginPath();
      fctx.arc(0, 0, 9, 0, Math.PI * 2);
      fctx.fill();
      fctx.restore();
    };
  }

  // ── Boot: WebGL when possible, Canvas2D otherwise ─────────────────────────
  var renderMode = "canvas2d-fallback";
  var render3d = null;
  var renderFallback = null;
  try {
    render3d = tryBootWebgl();
  } catch (err) {
    render3d = null;
  }
  if (render3d) {
    renderMode = "webgl";
  } else {
    renderFallback = setupFallback();
  }
  window.__STUDIO_RENDER_MODE__ = renderMode;
  window.__IMAGINEER_RENDER_MODE__ = renderMode;
  if (renderMode !== "webgl") badgeEl.textContent = "CANVAS 2D — FALLBACK";

  S.onFrame(function (seconds, progress) {
    var t = Math.max(0, Number(seconds) || 0);
    var p = Math.max(0, Math.min(1, Number(progress) || 0));
    updateOverlay(t, p);
    if (render3d) render3d(t, p);
    else if (renderFallback) renderFallback(t, p);
  });
})();
