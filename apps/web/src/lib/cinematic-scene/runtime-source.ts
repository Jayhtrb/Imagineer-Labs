/**
 * Three.js cinematic scene runtime (generated from the reviewed source in the
 * Cinematic Scene Studio implementation). It runs INSIDE the Browser Studio
 * sandbox: window.THREE (vendored 0.160.0) is injected by buildBrowserStudioHtml,
 * the scene spec arrives as window.__STUDIO_SPEC__.data, live preview timing is
 * owned by the Browser Studio rAF loop and deterministic renders are driven by
 * the existing `imagineer:frame` CustomEvent. Nothing here touches the network.
 *
 * The runtime is intentionally self-contained so the compiled document keeps
 * the existing CSP, HTML size limit and deterministic frame-capture protocol.
 */
export const THREE_CINEMATIC_RUNTIME_JS = String.raw`(function () {
  "use strict";
  var root = window;
  var STUDIO = root.STUDIO;
  var THREE = root.THREE;
  var spec = root.__STUDIO_SPEC__ || {};
  var DATA = spec.data && typeof spec.data === "object" ? spec.data : {};
  var W = Number(spec.width) > 0 ? Number(spec.width) : 1920;
  var H = Number(spec.height) > 0 ? Number(spec.height) : 1080;
  var FPS = Number(spec.fps) > 0 ? Number(spec.fps) : 30;
  var SHOTS = Array.isArray(DATA.shots) && DATA.shots.length ? DATA.shots : [{ durationSeconds: 6, cameraPreset: "push-in", cameraIntensity: 1, transition: "fade" }];
  var DURATION = 0;
  for (var si = 0; si < SHOTS.length; si++) DURATION += Math.max(0.5, Number(SHOTS[si].durationSeconds) || 4);
  if (Number(spec.durationSeconds) > 0) DURATION = Number(spec.durationSeconds);
  var LOOK = DATA.look && typeof DATA.look === "object" ? DATA.look : {};
  var TEMPLATE = DATA.template || "cloud-sea";
  var ORIENTATION = DATA.orientation === "portrait" ? "portrait" : "landscape";
  var QUALITY = DATA.quality === "cinematic" ? "cinematic" : DATA.quality === "preview" ? "preview" : "standard";
  var RENDER_SCALE = QUALITY === "cinematic" ? 1.5 : 1;
  var RW = Math.max(2, Math.round(W * RENDER_SCALE));
  var RH = Math.max(2, Math.round(H * RENDER_SCALE));
  var QUALITY_LEVEL = QUALITY === "cinematic" ? 2 : QUALITY === "preview" ? 0 : 1;
  var IS_PREVIEW = spec.preview === true;

  try {
    if (!THREE) throw new Error("Three.js runtime is unavailable.");
    if (!STUDIO || typeof STUDIO.onFrame !== "function") throw new Error("Browser Studio runtime is unavailable.");

    var canvas = document.getElementById("cine-canvas");
    if (!canvas) throw new Error("Canvas is missing.");
    document.documentElement.setAttribute("data-orientation", ORIENTATION);

    // ─── Small math helpers ──────────────────────────────────────────────
    function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
    function lerp(a, b, t) { return a + (b - a) * t; }
    function smoothstep(a, b, x) {
      if (a === b) return x < a ? 0 : 1;
      var t = clamp((x - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    }
    function hexToVec3(hex, fallback) {
      var value = typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : fallback || "#ffb27a";
      return [parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255];
    }
    function vec3(x, y, z) { return new THREE.Vector3(x, y, z); }
    function rngFactory(seed) {
      var s = seed >>> 0;
      return function () {
        s = (s + 0x6d2b79f5) | 0;
        var t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    function hashJS(x, y) {
      var v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
      return v - Math.floor(v);
    }
    function noiseJS(x, y) {
      var ix = Math.floor(x), iy = Math.floor(y);
      var fx = x - ix, fy = y - iy;
      var ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
      var a = hashJS(ix, iy), b = hashJS(ix + 1, iy), c = hashJS(ix, iy + 1), d = hashJS(ix + 1, iy + 1);
      return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
    }
    function fbmJS(x, y) {
      var v = 0, a = 0.5, px = x, py = y;
      for (var i = 0; i < 4; i++) { v += a * noiseJS(px, py); px *= 2.03; py *= 2.01; a *= 0.5; }
      return v;
    }

    // ─── Shared palettes and look controls ──────────────────────────────
    var BASE_PALETTES = {
      "cloud-sea": { top: "#020614", mid: "#0a1734", horizon: "#33456f", sun: "#b9c9ff", haze: "#4a5f8c", deep: "#0b1324", light: "#9eb4da", rock: "#101827", snow: "#d7e3f2", aurora: false },
      "golden-plains": { top: "#1e2d55", mid: "#7d5f7b", horizon: "#ffb061", sun: "#ffe2a6", haze: "#e0a273", deep: "#5b3c2a", light: "#d6a35d", rock: "#3b2b2d", snow: "#f3d9b8", aurora: false },
      "neon-horizon": { top: "#04051a", mid: "#1b1044", horizon: "#f05f88", sun: "#ffb3a6", haze: "#5a3a7c", deep: "#05060f", light: "#2a2c59", rock: "#0c0d21", snow: "#a8e9ff", aurora: false },
      "aurora-peaks": { top: "#020512", mid: "#06172a", horizon: "#0f3340", sun: "#a7dcff", haze: "#33586f", deep: "#06121f", light: "#2d4a66", rock: "#101c2d", snow: "#dbe7f3", aurora: true }
    };
    var MOOD_PALETTES = {
      dawn: { top: "#111a36", mid: "#4a4a78", horizon: "#ffa889", sun: "#ffd2b0", haze: "#9aa9cb", stars: 0.28 },
      golden: { top: "#25365f", mid: "#7c617e", horizon: "#ffb15f", sun: "#ffe3ac", haze: "#e3a574", stars: 0.10 },
      dusk: { top: "#090e2a", mid: "#2a1d54", horizon: "#e56a8a", sun: "#ffb38a", haze: "#7a6aa8", stars: 0.42 },
      night: { top: "#020612", mid: "#07162c", horizon: "#1b2c4c", sun: "#9fb9ff", haze: "#31466c", stars: 0.85 },
      storm: { top: "#080d14", mid: "#1c252e", horizon: "#5a6672", sun: "#c6d2dc", haze: "#73808c", stars: 0.05 }
    };
    var palette = {};
    var basePalette = BASE_PALETTES[TEMPLATE] || BASE_PALETTES["cloud-sea"];
    for (var pk in basePalette) palette[pk] = basePalette[pk];
    var mood = typeof LOOK.mood === "string" && MOOD_PALETTES[LOOK.mood] ? LOOK.mood : "signature";
    if (mood !== "signature") {
      var mp = MOOD_PALETTES[mood];
      palette.top = mp.top; palette.mid = mp.mid; palette.horizon = mp.horizon;
      palette.sun = mp.sun; palette.haze = mp.haze;
      basePalette = { stars: mp.stars, aurora: palette.aurora };
    } else {
      basePalette = { stars: TEMPLATE === "aurora-peaks" ? 0.85 : TEMPLATE === "neon-horizon" ? 0.4 : TEMPLATE === "golden-plains" ? 0.12 : 0.75, aurora: palette.aurora };
    }
    var accent = hexToVec3(LOOK.accentColor, "#ffb27a");
    var lookStars = clamp(Number(LOOK.stars), 0, 1);
    if (typeof LOOK.stars !== "number") lookStars = basePalette.stars;
    var lookHaze = typeof LOOK.haze === "number" ? clamp(LOOK.haze, 0, 1) : 0.45;
    var lookCloud = typeof LOOK.cloudCoverage === "number" ? clamp(LOOK.cloudCoverage, 0, 1) : 0.55;
    var lookGod = typeof LOOK.godRays === "number" ? clamp(LOOK.godRays, 0, 1) : 0.6;
    var lookBloom = typeof LOOK.bloom === "number" ? clamp(LOOK.bloom, 0, 1) : 0.55;
    var lookGrain = typeof LOOK.grain === "number" ? clamp(LOOK.grain, 0, 1) : 0.32;
    var lookVignette = typeof LOOK.vignette === "number" ? clamp(LOOK.vignette, 0, 1) : 0.45;
    var lookParticles = typeof LOOK.particles === "number" ? clamp(LOOK.particles, 0, 1) : 0.5;
    var lookExposure = typeof LOOK.exposure === "number" ? clamp(LOOK.exposure, 0.6, 1.6) : 1;
    var lookContrast = typeof LOOK.contrast === "number" ? clamp(LOOK.contrast, 0.7, 1.4) : 1.05;
    var lookSaturation = typeof LOOK.saturation === "number" ? clamp(LOOK.saturation, 0.5, 1.6) : 1.05;
    var lookAurora = palette.aurora ? 1 : 0;

    // ─── Shared GLSL ─────────────────────────────────────────────────────
    var NOISE_GLSL = [
      "float hash21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x*p.y); }",
      "float noise2(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(hash21(i), hash21(i+vec2(1.0,0.0)), u.x), mix(hash21(i+vec2(0.0,1.0)), hash21(i+vec2(1.0,1.0)), u.x), u.y); }",
      "float fbm2(vec2 p){ float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++){ v += a * noise2(p); p *= 2.03; a *= 0.5; } return v; }"
    ].join("\n");
    var SKY_GLSL = [
      "varying vec3 vDir;",
      "uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uSun; uniform vec3 uHaze;",
      "uniform vec3 uSunDir; uniform float uStars; uniform float uTime; uniform float uAurora;",
      "float hash31(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }",
      "float starfield(vec3 d, float dens){ vec3 p = d * 230.0; vec3 ip = floor(p); vec3 fp = fract(p); float h = hash31(ip); float tw = 0.55 + 0.45 * sin(uTime * 1.7 + h * 40.0); float s = smoothstep(0.12, 0.0, length(fp - 0.5)); return s * step(0.994 - dens * 0.05, h) * tw; }",
      "vec3 skyBase(vec3 d){ vec3 c = mix(uHorizon, uMid, smoothstep(-0.02, 0.22, d.y)); c = mix(c, uTop, smoothstep(0.18, 0.7, d.y)); return c; }"
    ].join("\n");
    var SKY_VERT = "varying vec3 vDir; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vDir = normalize(wp.xyz - cameraPosition); gl_Position = projectionMatrix * viewMatrix * wp; }";

    var SKY_FRAGS = {
      "cloud-sea": [
        "void main(){",
        "  vec3 d = normalize(vDir); vec3 col = skyBase(d);",
        "  float s = max(dot(d, normalize(uSunDir)), 0.0);",
        "  col += uSun * (pow(s, 420.0) * 1.6 + pow(s, 26.0) * 0.24 + pow(s, 5.0) * 0.05);",
        "  col += vec3(0.55, 0.68, 1.0) * starfield(d, uStars) * 1.35;",
        "  float n = fbm2(vec2(d.x / (abs(d.y) + 0.28) * 2.0 + uTime * 0.006, d.z / (abs(d.y) + 0.28) * 1.4));",
        "  float band = smoothstep(0.58, 0.85, n) * smoothstep(0.38, 0.0, abs(d.y - 0.07));",
        "  col = mix(col, uHorizon * 1.25 + uSun * 0.12, band * 0.45);",
        "  gl_FragColor = vec4(col, 1.0);",
        "}"
      ].join("\n"),
      "golden-plains": [
        "void main(){",
        "  vec3 d = normalize(vDir); vec3 col = skyBase(d);",
        "  float s = max(dot(d, normalize(uSunDir)), 0.0);",
        "  col += uSun * (pow(s, 900.0) * 2.6 + pow(s, 30.0) * 0.42 + pow(s, 4.0) * 0.12);",
        "  col += vec3(1.0, 0.62, 0.36) * pow(s, 10.0) * 0.18 * smoothstep(0.28, 0.0, d.y);",
        "  float n = fbm2(vec2(d.x / (d.y + 0.18) * 1.5 + uTime * 0.004, d.z / (d.y + 0.18) * 0.9));",
        "  float band = smoothstep(0.52, 0.82, n) * smoothstep(0.52, 0.12, d.y) * smoothstep(0.02, 0.12, d.y);",
        "  col = mix(col, mix(uSun, vec3(1.0, 0.88, 0.72), 0.35), band * 0.55);",
        "  col += vec3(0.7, 0.8, 1.0) * starfield(d, uStars) * 0.8;",
        "  gl_FragColor = vec4(col, 1.0);",
        "}"
      ].join("\n"),
      "neon-horizon": [
        "void main(){",
        "  vec3 d = normalize(vDir); vec3 col = skyBase(d);",
        "  float s = max(dot(d, normalize(uSunDir)), 0.0);",
        "  col += uSun * (pow(s, 500.0) * 1.2 + pow(s, 18.0) * 0.28 + pow(s, 4.0) * 0.08);",
        "  float band = fbm2(vec2(d.x * 3.0 + uTime * 0.01, d.z * 2.0 - uTime * 0.006));",
        "  col = mix(col, uHorizon * 1.2, smoothstep(0.55, 0.85, band) * smoothstep(0.42, 0.08, d.y) * 0.25);",
        "  col += vec3(0.6, 0.7, 1.0) * starfield(d, uStars) * 0.9;",
        "  gl_FragColor = vec4(col, 1.0);",
        "}"
      ].join("\n"),
      "aurora-peaks": [
        "void main(){",
        "  vec3 d = normalize(vDir); vec3 col = skyBase(d);",
        "  float s = max(dot(d, normalize(uSunDir)), 0.0);",
        "  col += uSun * (pow(s, 700.0) * 1.3 + pow(s, 22.0) * 0.22 + pow(s, 5.0) * 0.05);",
        "  col += vec3(0.62, 0.74, 1.0) * starfield(d, uStars) * 1.5;",
        "  float x = d.x * 4.0 + d.z * 2.6;",
        "  float bandY = d.y;",
        "  float veil = smoothstep(0.05, 0.3, bandY) * smoothstep(0.82, 0.42, bandY);",
        "  float ribbon = fbm2(vec2(x * 1.6 + uTime * 0.035, bandY * 5.0 - uTime * 0.02));",
        "  float wave = 0.5 + 0.5 * sin(x * 3.2 + ribbon * 5.0 + uTime * 0.06);",
        "  float curtain = smoothstep(0.5, 0.92, ribbon * 0.62 + wave * 0.5);",
        "  float ray = 0.55 + 0.45 * sin(x * 42.0 + ribbon * 9.0 + uTime * 0.05);",
        "  vec3 ac = mix(vec3(0.16, 0.96, 0.62), vec3(0.46, 0.36, 1.0), smoothstep(0.3, 0.78, bandY));",
        "  col += ac * veil * curtain * ray * (0.7 + 0.55 * fbm2(vec2(x * 2.2, uTime * 0.05))) * uAurora * 1.9;",
        "  gl_FragColor = vec4(col, 1.0);",
        "}"
      ].join("\n")
    };

    // ─── Renderer / camera / post ────────────────────────────────────────
    var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(1);
    renderer.setSize(RW, RH, false);
    renderer.setClearColor(0x05070d, 1);
    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(38, W / H, 0.1, 1800);
    var targetRT = new THREE.WebGLRenderTarget(RW, RH, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true, stencilBuffer: false });
    var TIME = { value: 0 };
    var billboards = [];

    var postScene = new THREE.Scene();
    var postCamera = new THREE.Camera();
    var postUniforms = {
      tColor: { value: targetRT.texture },
      uTime: TIME,
      uRes: { value: new THREE.Vector2(RW, RH) },
      uExposure: { value: lookExposure },
      uContrast: { value: lookContrast },
      uSaturation: { value: lookSaturation },
      uTint: { value: vec3(accent[0], accent[1], accent[2]) },
      uGodRays: { value: lookGod },
      uBloom: { value: lookBloom },
      uGrain: { value: lookGrain },
      uVignette: { value: lookVignette },
      uChromatic: { value: QUALITY === "cinematic" ? 0.9 : QUALITY === "standard" ? 0.45 : 0.25 },
      uSun: { value: new THREE.Vector2(0.5, 0.7) },
      uSunStrength: { value: 1 },
      uFade: { value: 1 },
      uQuality: { value: QUALITY_LEVEL }
    };
    var POST_FRAG = [
      "varying vec2 vUv;",
      "uniform sampler2D tColor; uniform vec2 uRes; uniform float uTime;",
      "uniform float uExposure; uniform float uContrast; uniform float uSaturation; uniform vec3 uTint;",
      "uniform float uGodRays; uniform float uBloom; uniform float uGrain; uniform float uVignette; uniform float uChromatic;",
      "uniform vec2 uSun; uniform float uSunStrength; uniform float uFade; uniform float uQuality;",
      "float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }",
      "float hash21b(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }",
      "vec3 sceneAt(vec2 uv){ return texture2D(tColor, clamp(uv, 0.0015, 0.9985)).rgb; }",
      "void main(){",
      "  vec2 uv = vUv; vec2 centered = uv - 0.5;",
      "  float ca = uChromatic * 0.012 * dot(centered, centered);",
      "  vec3 col;",
      "  col.r = sceneAt(uv + centered * ca).r;",
      "  col.g = sceneAt(uv).g;",
      "  col.b = sceneAt(uv - centered * ca).b;",
      "  float rays = 0.0;",
      "  if (uGodRays > 0.001 && uSunStrength > 0.001) {",
      "    float taps = uQuality > 1.5 ? 20.0 : (uQuality > 0.5 ? 14.0 : 8.0);",
      "    vec2 dir = uSun - uv;",
      "    vec2 p = uv; float weight = 1.0; float total = 0.0;",
      "    for (int i = 0; i < 20; i++) {",
      "      if (float(i) >= taps) break;",
      "      p += dir * (0.55 / taps);",
      "      vec3 s = sceneAt(p);",
      "      float l = max(luma(s) - 0.33, 0.0);",
      "      rays += l * weight; total += weight; weight *= 0.9;",
      "    }",
      "    rays = rays / max(total, 0.001);",
      "    rays *= smoothstep(0.0, 0.5, length(uSun - uv) * 0.6 + 0.25);",
      "  }",
      "  col += uTint * rays * uGodRays * 2.3;",
      "  vec3 bloom = vec3(0.0);",
      "  if (uBloom > 0.001) {",
      "    float btaps = uQuality > 1.5 ? 12.0 : (uQuality > 0.5 ? 8.0 : 4.0);",
      "    for (int i = 0; i < 12; i++) {",
      "      if (float(i) >= btaps) break;",
      "      float a = float(i) * 2.399963 + 0.7;",
      "      float r = 0.012 + 0.018 * (float(i) / btaps);",
      "      vec3 s = sceneAt(uv + vec2(cos(a), sin(a)) * r);",
      "      bloom += max(s - 0.52, vec3(0.0));",
      "    }",
      "    bloom /= btaps;",
      "  }",
      "  col += bloom * uBloom * 2.0;",
      "  col *= uExposure;",
      "  float l = luma(col);",
      "  col = mix(vec3(l), col, uSaturation);",
      "  col = (col - 0.5) * uContrast + 0.5;",
      "  col += uTint * 0.06 * smoothstep(0.55, 1.0, l);",
      "  float v = smoothstep(0.86, 0.28, length(centered * vec2(1.06, 1.0)));",
      "  col *= mix(1.0, v, uVignette);",
      "  float g = hash21b(floor(uv * uRes) + vec2(uTime * 13.0, uTime * 7.0)) - 0.5;",
      "  col += g * uGrain * 0.095;",
      "  col *= uFade;",
      "  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);",
      "}"
    ].join("\n");
    var postMaterial = new THREE.ShaderMaterial({
      uniforms: postUniforms,
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: POST_FRAG,
      depthTest: false,
      depthWrite: false
    });
    postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMaterial));

    // ─── Reusable material / effect helpers ──────────────────────────────
    function skyMaterial(fragment) {
      return new THREE.ShaderMaterial({
        uniforms: {
          uTop: { value: vec3(hexToVec3(palette.top)[0], hexToVec3(palette.top)[1], hexToVec3(palette.top)[2]) },
          uMid: { value: vec3(hexToVec3(palette.mid)[0], hexToVec3(palette.mid)[1], hexToVec3(palette.mid)[2]) },
          uHorizon: { value: vec3(hexToVec3(palette.horizon)[0], hexToVec3(palette.horizon)[1], hexToVec3(palette.horizon)[2]) },
          uSun: { value: vec3(hexToVec3(palette.sun)[0], hexToVec3(palette.sun)[1], hexToVec3(palette.sun)[2]) },
          uHaze: { value: vec3(hexToVec3(palette.haze)[0], hexToVec3(palette.haze)[1], hexToVec3(palette.haze)[2]) },
          uSunDir: { value: vec3(-0.45, 0.12, -0.88).normalize() },
          uStars: { value: lookStars },
          uTime: TIME,
          uAurora: { value: lookAurora }
        },
        vertexShader: SKY_VERT,
        fragmentShader: SKY_GLSL + "\n" + NOISE_GLSL + "\n" + fragment,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false
      });
    }
    function addSky(fragment, sunDir) {
      var mat = skyMaterial(fragment);
      if (sunDir) mat.uniforms.uSunDir.value.copy(vec3(sunDir[0], sunDir[1], sunDir[2]).normalize());
      var mesh = new THREE.Mesh(new THREE.SphereGeometry(480, 48, 24), mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = -100;
      scene.add(mesh);
      return mesh;
    }
    function surfaceMaterial(baseHex, rimHex) {
      var b = hexToVec3(baseHex), r = hexToVec3(rimHex);
      return new THREE.ShaderMaterial({
        uniforms: {
          uBase: { value: vec3(b[0], b[1], b[2]) },
          uRim: { value: vec3(r[0], r[1], r[2]) },
          uLight: { value: vec3(-0.45, 0.72, 0.52).normalize() }
        },
        vertexShader: "varying vec3 vN; varying vec3 vW; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * wp; }",
        fragmentShader: [
          "varying vec3 vN; varying vec3 vW; uniform vec3 uBase; uniform vec3 uRim; uniform vec3 uLight;",
          "void main(){ vec3 n = normalize(vN); vec3 v = normalize(cameraPosition - vW); float diff = max(dot(n, normalize(uLight)), 0.0); float rim = pow(1.0 - max(dot(n, v), 0.0), 2.6); vec3 c = uBase * (0.3 + 0.95 * diff) + uRim * rim * 0.5; gl_FragColor = vec4(c, 1.0); }"
        ].join("\n")
      });
    }
    function flatMaterial(rgb, opacity) {
      return new THREE.ShaderMaterial({
        uniforms: { uColor: { value: vec3(rgb[0], rgb[1], rgb[2]) }, uOpacity: { value: opacity == null ? 1 : opacity } },
        vertexShader: "varying vec3 vW; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }",
        fragmentShader: "varying vec3 vW; uniform vec3 uColor; uniform float uOpacity; void main(){ gl_FragColor = vec4(uColor, uOpacity); }",
        transparent: opacity != null && opacity < 1,
        depthWrite: opacity == null || opacity >= 1
      });
    }
    function glowMaterial(rgb, opacity) {
      return new THREE.MeshBasicMaterial({ color: new THREE.Color(rgb[0], rgb[1], rgb[2]), transparent: true, opacity: opacity == null ? 1 : opacity, blending: THREE.AdditiveBlending, depthWrite: false });
    }
    function addBillboard(pos, rgb, size, opacity) {
      var mat = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: vec3(rgb[0], rgb[1], rgb[2]) }, uOpacity: { value: opacity == null ? 0.7 : opacity } },
        vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: "varying vec2 vUv; uniform vec3 uColor; uniform float uOpacity; void main(){ float d = length(vUv - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d); a = pow(a, 2.4); gl_FragColor = vec4(uColor, a * uOpacity); }",
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true
      });
      var mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.scale.set(size, size, 1);
      mesh.renderOrder = 6;
      scene.add(mesh);
      billboards.push(mesh);
      return mesh;
    }
    function addParticles(opts) {
      var count = Math.round(opts.count * (0.45 + lookParticles * 0.9) * (QUALITY === "preview" ? 0.35 : QUALITY === "cinematic" ? 1.15 : 0.75));
      if (count < 8 || lookParticles <= 0.02) return;
      var rnd = rngFactory(opts.seed || 7);
      var pos = new Float32Array(count * 3), phase = new Float32Array(count);
      for (var i = 0; i < count; i++) {
        pos[i * 3] = lerp(opts.min[0], opts.max[0], rnd());
        pos[i * 3 + 1] = lerp(opts.min[1], opts.max[1], rnd());
        pos[i * 3 + 2] = lerp(opts.min[2], opts.max[2], rnd());
        phase[i] = rnd();
      }
      var geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("aPhase", new THREE.BufferAttribute(phase, 1));
      var rgb = opts.color || [1, 1, 1];
      var mat = new THREE.ShaderMaterial({
        uniforms: { uTime: TIME, uColor: { value: vec3(rgb[0], rgb[1], rgb[2]) }, uSize: { value: (opts.size || 1.4) * (QUALITY === "cinematic" ? 1.35 : QUALITY === "preview" ? 0.9 : 1.1) }, uOpacity: { value: (opts.opacity || 0.55) * (0.55 + lookParticles * 0.65) } },
        vertexShader: [
          "attribute float aPhase; varying float vPhase; uniform float uTime; uniform float uSize;",
          "void main(){ vec3 p = position; p.x += sin(uTime * 0.11 + aPhase * 6.283) * 2.6; p.y += sin(uTime * 0.09 + aPhase * 12.566) * 1.7; vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_PointSize = clamp(uSize * (240.0 / max(-mv.z, 1.0)), 1.0, 16.0); gl_Position = projectionMatrix * mv; vPhase = aPhase; }"
        ].join("\n"),
        fragmentShader: [
          "varying float vPhase; uniform vec3 uColor; uniform float uOpacity; uniform float uTime;",
          "void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.04, d); float tw = 0.55 + 0.45 * sin(vPhase * 30.0 + uTime * 1.4); gl_FragColor = vec4(uColor, a * uOpacity * tw); }"
        ].join("\n"),
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true
      });
      var points = new THREE.Points(geo, mat);
      points.frustumCulled = false;
      scene.add(points);
    }
    function beamMaterial(color, opacity) {
      return new THREE.ShaderMaterial({
        uniforms: { uColor: { value: vec3(color[0], color[1], color[2]) }, uOpacity: { value: opacity == null ? 0.35 : opacity }, uTime: TIME },
        vertexShader: "varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }",
        fragmentShader: "varying vec2 vUv; varying vec3 vW; uniform vec3 uColor; uniform float uOpacity; uniform float uTime; void main(){ float fade = smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.45, vUv.y); float pulse = 0.72 + 0.28 * sin(uTime * 1.3 + vW.x * 0.2); gl_FragColor = vec4(uColor, fade * pulse * uOpacity); }",
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
      });
    }
    function clothColor(rgb, k) { return [clamp(rgb[0] * k, 0, 1), clamp(rgb[1] * k, 0, 1), clamp(rgb[2] * k, 0, 1)]; }

    // ─── Templates ───────────────────────────────────────────────────────
    var rig = { target: [0, 24, 0], base: [8, 40, 74], travel: 18, height: 12 };
    var sunDir = [-0.45, 0.14, -0.88];
    var sunPosition = [-140, 60, -320];

    function buildCloudSea() {
      rig = { target: [0, 30, 0], base: [9, 40, 76], travel: 16, height: 12 };
      sunDir = [-0.5, 0.16, -0.85];
      sunPosition = [-150, 70, -330];
      addSky(SKY_FRAGS["cloud-sea"], sunDir);

      var cloudGeo = new THREE.PlaneGeometry(2600, 2600, 1, 1);
      cloudGeo.rotateX(-Math.PI / 2);
      var cloudMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: TIME,
          uCoverage: { value: lookCloud },
          uSteps: { value: QUALITY === "preview" ? 6 : QUALITY === "cinematic" ? 12 : 9 },
          uDeep: { value: vec3.apply(null, hexToVec3(palette.deep)) },
          uLight: { value: vec3.apply(null, hexToVec3(palette.light)) },
          uHorizon: { value: vec3.apply(null, hexToVec3(palette.horizon)) },
          uSun: { value: vec3.apply(null, hexToVec3(palette.sun)) },
          uAccent: { value: vec3(accent[0], accent[1], accent[2]) },
          uHaze: { value: lookHaze }
        },
        vertexShader: "varying vec3 vWorld; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vWorld = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }",
        fragmentShader: [
          "varying vec3 vWorld; uniform float uTime; uniform float uCoverage; uniform float uSteps;",
          "uniform vec3 uDeep; uniform vec3 uLight; uniform vec3 uHorizon; uniform vec3 uSun; uniform vec3 uAccent; uniform float uHaze;",
          "float hash21c(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }",
          "float noise2c(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(hash21c(i), hash21c(i+vec2(1.0,0.0)), u.x), mix(hash21c(i+vec2(0.0,1.0)), hash21c(i+vec2(1.0,1.0)), u.x), u.y); }",
          "float fbm2c(vec2 p){ float v = 0.0; float a = 0.5; mat2 r = mat2(0.80, 0.60, -0.60, 0.80); for (int i = 0; i < 4; i++){ v += a * noise2c(p); p = r * p * 2.03; a *= 0.5; } return v; }",
          "void main(){",
          "  vec3 ro = cameraPosition; vec3 rd = normalize(vWorld - cameraPosition);",
          "  if (rd.y > -0.0005) { gl_FragColor = vec4(uHorizon, 1.0); return; }",
          "  float tEnd = min((-ro.y) / rd.y, 850.0);",
          "  float jitter = 0.5 + (hash21c(gl_FragCoord.xy + 17.0) - 0.5) * 0.55;",
          "  float acc = 0.0; vec3 col = vec3(0.0);",
          "  for (int i = 0; i < 16; i++) {",
          "    if (float(i) >= uSteps) break;",
          "    float u = (float(i) + jitter) / (uSteps + 0.0);",
          "    float t = mix(tEnd * 0.025, tEnd * 0.92, u);",
          "    vec3 p = ro + rd * t;",
          "    float h = p.y;",
          "    float height = smoothstep(-2.0, 5.0, h) * exp(-max(h, 0.0) * 0.062);",
          "    float n = fbm2c(p.xz * 0.0085 + vec2(0.0, uTime * 0.010));",
          "    n += 0.32 * fbm2c(p.xz * 0.027 + vec2(uTime * 0.008, 0.0));",
          "    n *= 0.80;",
          "    float lo = 0.42 - uCoverage * 0.23;",
          "    float hi = 0.80 - uCoverage * 0.20;",
          "    float base = smoothstep(lo, hi, n);",
          "    float shade = smoothstep(0.58, 0.93, n + 0.12 * fbm2c(p.xz * 0.055 + vec2(3.0, uTime * 0.02)));",
          "    vec3 cc = mix(uDeep, uLight, base * 0.55 + shade * 0.45);",
          "    float glow = exp(-length(p.xz) * 0.016);",
          "    cc += uAccent * 0.28 * glow;",
          "    cc += uSun * 0.14 * exp(-length(p.xz + vec2(120.0, 60.0)) * 0.006);",
          "    float a = clamp(base * height * 0.8, 0.0, 1.0);",
          "    col = mix(col, cc, a);",
          "    acc = 1.0 - (1.0 - acc) * (1.0 - a);",
          "  }",
          "  col = mix(uHorizon, col, smoothstep(0.08, 0.55, acc));",
          "  col = mix(col, uHorizon, uHaze * 0.22);",
          "  gl_FragColor = vec4(col, 1.0);",
          "}"
        ].join("\n"),
        side: THREE.DoubleSide
      });
      var clouds = new THREE.Mesh(cloudGeo, cloudMat);
      clouds.renderOrder = 0;
      scene.add(clouds);

      // Hero station
      var group = new THREE.Group();
      group.position.set(0, 0, 0);
      var hull = surfaceMaterial("#1a2334", "#8fa6d6");
      var darkHull = surfaceMaterial("#0b111c", "#5f7398");
      var addMesh = function (geo, mat, x, y, z, rx, ry, rz, parent) {
        var m = new THREE.Mesh(geo, mat);
        m.position.set(x || 0, y || 0, z || 0);
        if (rx) m.rotation.x = rx;
        if (ry) m.rotation.y = ry;
        if (rz) m.rotation.z = rz;
        (parent || group).add(m);
        return m;
      };
      addMesh(new THREE.CylinderGeometry(2.4, 4.4, 22, 24), hull, 0, 24, 0, 0, 0, 0, group);
      addMesh(new THREE.SphereGeometry(4.6, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), hull, 0, 35, 0, 0, 0, 0, group);
      addMesh(new THREE.CylinderGeometry(0.14, 0.28, 16, 10), darkHull, 0, 47, 0, 0, 0, 0, group);
      addMesh(new THREE.CylinderGeometry(7.2, 8.8, 2.2, 28), darkHull, 0, 13, 0, 0, 0, 0, group);
      addMesh(new THREE.BoxGeometry(4.2, 5.4, 4.2), hull, 6.8, 27, 0, 0, 0, 0, group);
      addMesh(new THREE.BoxGeometry(4.2, 5.4, 4.2), hull, -6.8, 27, 0, 0, 0, 0, group);
      addMesh(new THREE.BoxGeometry(3.2, 2.2, 8.0), darkHull, 0, 20, 0, 0, 0, 0, group);
      var ringMat = surfaceMaterial("#121c2d", "#9fb6e8");
      addMesh(new THREE.TorusGeometry(13.5, 0.42, 8, 72), ringMat, 0, 31, 0, Math.PI / 2, 0, 0, group);
      addMesh(new THREE.TorusGeometry(16.2, 0.16, 6, 72), ringMat, 0, 31.5, 0, Math.PI / 2, 0, 0, group);
      var windowColor = clothColor(accent, 0.9);
      for (var w = 0; w < 8; w++) {
        var wa = (w / 8) * Math.PI * 2;
        addMesh(new THREE.BoxGeometry(0.55 + (w % 3) * 0.25, 0.9, 0.16), glowMaterial(clothColor(accent, 0.5 + 0.3 * (w % 2)), 0.9), Math.cos(wa) * 3.6, 20 + (w % 4) * 2.6, Math.sin(wa) * 3.6, 0, -wa + Math.PI / 2, 0, group);
      }
      addMesh(new THREE.SphereGeometry(0.7, 12, 8), glowMaterial(clothColor(accent, 1.0), 0.95), 0, 56.2, 0, 0, 0, 0, group);
      addMesh(new THREE.SphereGeometry(0.42, 10, 8), glowMaterial([0.7, 0.85, 1.0], 0.9), 6.8, 46.2, 0, 0, 0, 0, group);
      addMesh(new THREE.SphereGeometry(0.42, 10, 8), glowMaterial([0.7, 0.85, 1.0], 0.9), -6.8, 46.2, 0, 0, 0, 0, group);
      scene.add(group);

      addBillboard([0, 29, 0], accent, 34, 0.5);
      addBillboard([0, 29, 0], [0.55, 0.7, 1.0], 58, 0.25);
      addBillboard([0, 56.2, 0], accent, 12, 0.8);
      addBillboard([9.5, 20, 1.2], [0.45, 0.65, 1.0], 18, 0.38);
      addBillboard([-9.5, 20, 1.2], [0.45, 0.65, 1.0], 18, 0.38);
      var beamMatA = beamMaterial([0.42, 0.62, 1.0], 0.34);
      var beamMatB = beamMaterial(clothColor(accent, 0.8), 0.22);
      var beamGeo = new THREE.CylinderGeometry(0.35, 5.6, 90, 18, 1, true);
      var b1 = addMesh(beamGeo, beamMatA, 6.2, -28, 0, 0, 0, 0, group);
      var b2 = addMesh(beamGeo, beamMatB, -6.2, -28, 0, 0, 0, 0, group);
      b1.renderOrder = 4; b2.renderOrder = 4;

      addParticles({ seed: 21, count: 180, min: [-48, 6, -10], max: [48, 58, 42], color: [0.72, 0.82, 1.0], size: 1.5, opacity: 0.55 });
      addParticles({ seed: 22, count: 70, min: [-20, 8, 8], max: [20, 28, 50], color: clothColor(accent, 1.0), size: 2.4, opacity: 0.35 });
    }

    function terrainHeightJS(x, z) {
      var h = 2.2 * (fbmJS(x * 0.013 + 4.1, z * 0.013 + 1.7) - 0.45);
      h += 0.7 * (fbmJS(x * 0.05 + 9.0, z * 0.05 + 3.0) - 0.45);
      h += Math.max(0, (-z - 70) * 0.035);
      return h;
    }

    function buildGoldenPlains() {
      rig = { target: [0, 20, -22], base: [9, 19, 62], travel: 18, height: 9 };
      sunDir = [-0.55, 0.08, -0.83];
      sunPosition = [-240, 26, -360];
      addSky(SKY_FRAGS["golden-plains"], sunDir);

      // Distant ridges — two layers of atmospheric silhouettes
      var ridgeFragment = [
        "varying vec2 vUv; uniform vec3 uFar; uniform vec3 uMid; uniform vec3 uLight; uniform float uHaze; uniform float uSeed; uniform float uTime;",
        "float hash21r(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }",
        "float noise2r(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(hash21r(i), hash21r(i+vec2(1.0,0.0)), u.x), mix(hash21r(i+vec2(0.0,1.0)), hash21r(i+vec2(1.0,1.0)), u.x), u.y); }",
        "float fbm2r(vec2 p){ float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++){ v += a * noise2r(p); p *= 2.03; a *= 0.5; } return v; }",
        "void main(){",
        "  float x = vUv.x;",
        "  float ridge = 0.34 + 0.26 * fbm2r(vec2(x * 3.6 + uSeed, 0.3 + uSeed * 0.13)) + 0.14 * fbm2r(vec2(x * 11.0 + uSeed * 2.0, 1.7));",
        "  ridge += 0.10 * pow(abs(sin((x + uSeed) * 6.2831)), 1.4);",
        "  if (vUv.y > ridge) discard;",
        "  float edge = smoothstep(ridge - 0.05, ridge, vUv.y);",
        "  float snow = smoothstep(ridge - 0.22, ridge - 0.02, vUv.y) * smoothstep(0.25, 0.75, fbm2r(vec2(x * 16.0 + uSeed, 2.0)));",
        "  vec3 rock = mix(uFar, uMid, smoothstep(0.0, ridge, vUv.y));",
        "  vec3 col = mix(rock, uLight, snow * 0.38);",
        "  col += uLight * edge * 0.08;",
        "  col = mix(col, uMid, uHaze * 0.34);",
        "  gl_FragColor = vec4(col, 1.0);",
        "}"
      ].join("\n");
      var addRidge = function (width, height, z, y, seed, darkMix, hazeMix) {
        var mat = new THREE.ShaderMaterial({
          uniforms: {
            uFar: { value: vec3.apply(null, hexToVec3(palette.deep)) },
            uMid: { value: vec3.apply(null, clothColor(hexToVec3(palette.haze), darkMix)) },
            uLight: { value: vec3.apply(null, hexToVec3(palette.sun)) },
            uHaze: { value: lookHaze * hazeMix },
            uSeed: { value: seed },
            uTime: TIME
          },
          vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
          fragmentShader: ridgeFragment,
          transparent: true, depthWrite: false, side: THREE.DoubleSide
        });
        var mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height, 1, 1), mat);
        mesh.position.set(0, y, z);
        mesh.renderOrder = 1;
        scene.add(mesh);
      };
      addRidge(900, 120, -250, 54, 3.1, 0.85, 0.75);
      addRidge(720, 96, -180, 42, 7.4, 0.62, 0.5);
      addRidge(540, 68, -128, 28, 12.6, 0.42, 0.24);

      // Ground
      var geo = new THREE.PlaneGeometry(900, 620, 110, 80);
      geo.rotateX(-Math.PI / 2);
      var posAttr = geo.attributes.position;
      for (var i = 0; i < posAttr.count; i++) {
        var gx = posAttr.getX(i), gz = posAttr.getZ(i);
        posAttr.setY(i, terrainHeightJS(gx, gz));
      }
      geo.computeVertexNormals();
      var groundMat = new THREE.ShaderMaterial({
        uniforms: {
          uDeep: { value: vec3.apply(null, hexToVec3(palette.deep)) },
          uLight: { value: vec3.apply(null, hexToVec3(palette.light)) },
          uGrass: { value: vec3(0.38, 0.35, 0.16) },
          uSun: { value: vec3.apply(null, hexToVec3(palette.sun)) },
          uHaze: { value: lookHaze },
          uHazeColor: { value: vec3.apply(null, hexToVec3(palette.haze)) },
          uSunDir: { value: vec3(sunDir[0], sunDir[1], sunDir[2]).normalize() }
        },
        vertexShader: "varying vec3 vW; varying vec3 vN; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * wp; }",
        fragmentShader: [
          "varying vec3 vW; varying vec3 vN; uniform vec3 uDeep; uniform vec3 uLight; uniform vec3 uGrass; uniform vec3 uSun; uniform vec3 uHazeColor; uniform vec3 uSunDir; uniform float uHaze;",
          "float hash21g(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }",
          "float noise2g(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(hash21g(i), hash21g(i+vec2(1.0,0.0)), u.x), mix(hash21g(i+vec2(0.0,1.0)), hash21g(i+vec2(1.0,1.0)), u.x), u.y); }",
          "float fbm2g(vec2 p){ float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++){ v += a * noise2g(p); p *= 2.03; a *= 0.5; } return v; }",
          "void main(){",
          "  vec3 n = normalize(vN); float diff = max(dot(n, normalize(uSunDir)), 0.0);",
          "  float patchy = fbm2g(vW.xz * 0.035);",
          "  vec3 base = mix(uDeep, uLight, smoothstep(0.28, 0.75, patchy));",
          "  base = mix(base, uGrass * (0.5 + 0.8 * patchy), smoothstep(0.38, 0.7, fbm2g(vW.xz * 0.06 + 3.0)) * 0.65);",
          "  vec3 col = base * (0.34 + 0.85 * diff) + uSun * 0.12 * pow(1.0 - max(dot(n, normalize(cameraPosition - vW)), 0.0), 2.0);",
          "  float dist = length(vW - cameraPosition);",
          "  col = mix(col, uHazeColor, smoothstep(55.0, 240.0, dist) * (0.35 + 0.35 * uHaze));",
          "  gl_FragColor = vec4(col, 1.0);",
          "}"
        ].join("\n")
      });
      var ground = new THREE.Mesh(geo, groundMat);
      scene.add(ground);

      // Hero tower
      var baseY = terrainHeightJS(0, -14);
      var group = new THREE.Group();
      group.position.set(0, baseY, -14);
      var towerMat = surfaceMaterial("#2a1c1c", "#ffcf9c");
      var stoneMat = surfaceMaterial("#352727", "#e6b27a");
      var add = function (geo2, mat, x, y, z, rx, ry, rz) {
        var m = new THREE.Mesh(geo2, mat);
        m.position.set(x || 0, y || 0, z || 0);
        if (rx) m.rotation.x = rx;
        if (ry) m.rotation.y = ry;
        if (rz) m.rotation.z = rz;
        group.add(m);
        return m;
      };
      add(new THREE.CylinderGeometry(3.2, 6.0, 9, 8), stoneMat, 0, 4.5, 0);
      add(new THREE.CylinderGeometry(1.4, 3.1, 36, 10), towerMat, 0, 26, 0);
      add(new THREE.CylinderGeometry(2.6, 2.0, 4.5, 10), stoneMat, 0, 45.5, 0);
      add(new THREE.TorusGeometry(6.4, 0.26, 8, 40), glowMaterial(clothColor(accent, 0.9), 0.55), 0, 38, 0, Math.PI / 2, 0, 0);
      add(new THREE.SphereGeometry(0.55, 12, 8), glowMaterial(clothColor(accent, 1.0), 0.95), 0, 50, 0);
      // Standing stones
      for (var s = 0; s < 5; s++) {
        var ang = -1.9 + s * 0.35;
        var dist = 11 + (s % 2) * 5;
        var px = Math.sin(ang) * dist, pz = Math.cos(ang) * dist * 0.5 - 2;
        add(new THREE.BoxGeometry(1.1 + (s % 2) * 0.8, 4.5 + (s % 3) * 2.4, 1.2), stoneMat, px, terrainHeightJS(px, pz + -14) + 2.4, pz);
      }
      scene.add(group);
      addBillboard([0, baseY + 42, -14], accent, 20, 0.34);
      addBillboard([0, baseY + 50, -14], [1.0, 0.85, 0.6], 15, 0.42);

      addParticles({ seed: 31, count: 150, min: [-46, 1, -18], max: [46, 24, 56], color: [1.0, 0.82, 0.58], size: 1.5, opacity: 0.4 });
    }

    function buildNeonHorizon() {
      rig = { target: [0, 27, -50], base: [0, 22, 76], travel: 13, height: 8 };
      sunDir = [-0.2, 0.06, -0.97];
      sunPosition = [-60, 24, -360];
      addSky(SKY_FRAGS["neon-horizon"], sunDir);

      // Wet grid ground
      var groundMat = new THREE.ShaderMaterial({
        uniforms: {
          uBase: { value: vec3.apply(null, hexToVec3(palette.deep)) },
          uHorizon: { value: vec3.apply(null, hexToVec3(palette.horizon)) },
          uAccent: { value: vec3(accent[0], accent[1], accent[2]) },
          uTime: TIME,
          uHaze: { value: lookHaze }
        },
        vertexShader: "varying vec3 vW; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }",
        fragmentShader: NOISE_GLSL + "\n" + [
          "varying vec3 vW; uniform vec3 uBase; uniform vec3 uHorizon; uniform vec3 uAccent; uniform float uTime; uniform float uHaze;",
          "void main(){",
          "  vec2 g = vW.xz * 0.11;",
          "  float gx = abs(fract(g.x) - 0.5); float gz = abs(fract(g.y) - 0.5);",
          "  float line = max(smoothstep(0.46, 0.5, gx), smoothstep(0.46, 0.5, gz));",
          "  float dist = length(vW - cameraPosition);",
          "  vec3 col = uBase + uAccent * line * 0.55 * smoothstep(160.0, 20.0, dist);",
          "  col += uHorizon * 0.16 * smoothstep(0.4, 1.0, noise2(vec2(vW.x * 0.08 + uTime * 0.02, vW.z * 0.05))) * smoothstep(100.0, 25.0, dist);",
          "  col = mix(col, uHorizon * 0.5, smoothstep(60.0, 190.0, dist) * (0.55 + 0.35 * uHaze));",
          "  gl_FragColor = vec4(col, 1.0);",
          "}"
        ].join("\n"),
        depthWrite: true
      });
      var groundGeo = new THREE.PlaneGeometry(700, 700);
      groundGeo.rotateX(-Math.PI / 2);
      var ground = new THREE.Mesh(groundGeo, groundMat);
      ground.position.y = 0;
      scene.add(ground);

      // Buildings
      var rnd = rngFactory(97);
      var bFrag = [
        "varying vec2 vUv; varying vec3 vW; uniform vec3 uDark; uniform vec3 uGlow; uniform vec3 uWindow; uniform vec3 uHorizon; uniform float uSeed; uniform float uHaze; uniform float uTime;",
        "float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }",
        "void main(){",
        "  vec2 cells = vec2(5.0, 16.0 + uSeed * 5.0);",
        "  vec2 cell = floor(vUv * cells); vec2 f = fract(vUv * cells);",
        "  float lit = step(0.66, h21(cell + uSeed * 31.7));",
        "  float win = step(0.34, f.x) * step(f.x, 0.78) * step(0.3, f.y) * step(f.y, 0.72);",
        "  vec3 windowColor = mix(uGlow, uWindow, step(0.5, h21(cell + 7.3 + uSeed)));",
        "  vec3 col = mix(uDark, windowColor, lit * win * 0.85);",
        "  col += uGlow * 0.12 * smoothstep(0.94, 1.0, vUv.y);",
        "  float dist = length(vW - cameraPosition);",
        "  col = mix(col, uHorizon * 0.55, smoothstep(35.0, 170.0, dist) * (0.4 + 0.35 * uHaze));",
        "  gl_FragColor = vec4(col, 1.0);",
        "}"
      ].join("\n");
      var addBuilding = function (x, z, w, d, h, seed) {
        var mat = new THREE.ShaderMaterial({
          uniforms: {
            uDark: { value: vec3.apply(null, clothColor(hexToVec3(palette.deep), 1.5)) },
            uGlow: { value: vec3(accent[0], accent[1], accent[2]) },
            uWindow: { value: vec3(1.0, 0.82, 0.72) },
            uHorizon: { value: vec3.apply(null, hexToVec3(palette.horizon)) },
            uSeed: { value: seed },
            uHaze: { value: lookHaze },
            uTime: TIME
          },
          vertexShader: "varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }",
          fragmentShader: bFrag
        });
        var mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        mesh.position.set(x, h / 2, z);
        scene.add(mesh);
        return mesh;
      };
      for (var b = 0; b < 24; b++) {
        var side = b % 2 === 0 ? -1 : 1;
        var lane = Math.floor(b / 2);
        var z = -6 - lane * 11.5 - rnd() * 3.5;
        var x = side * (19 + rnd() * 7 + (lane % 2) * 3.5);
        var h = 15 + rnd() * 24 + (lane === 0 ? 4 : 0);
        addBuilding(x, z, 7 + rnd() * 4, 8 + rnd() * 5, h, 1 + rnd() * 9);
      }
      // Skyline backdrop
      for (var bb = 0; bb < 12; bb++) {
        var bx = -160 + bb * 29 + rnd() * 8;
        addBuilding(bx, -178 - rnd() * 24, 12 + rnd() * 8, 10, 30 + rnd() * 42, 3 + rnd() * 9);
      }

      // Portal ring and its halo
      var ringGroup = new THREE.Group();
      ringGroup.position.set(0, 29, -96);
      var ringMat = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: vec3(accent[0], accent[1], accent[2]) }, uAlt: { value: vec3(1.0, 0.42, 0.72) }, uTime: TIME },
        vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: "varying vec2 vUv; uniform vec3 uColor; uniform vec3 uAlt; uniform float uTime; void main(){ float pulse = 0.72 + 0.28 * sin(uTime * 1.7 + vUv.x * 30.0); vec3 c = mix(uColor, uAlt, 0.5 + 0.5 * sin(vUv.x * 18.0 + uTime * 0.6)); gl_FragColor = vec4(c * (0.8 + 0.5 * pulse), 1.0); }",
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false
      });
      var torus = new THREE.Mesh(new THREE.TorusGeometry(15.5, 0.5, 10, 96), ringMat);
      ringGroup.add(torus);
      scene.add(ringGroup);
      addBillboard([0, 29, -96], accent, 48, 0.32);
      addBillboard([0, 29, -96], [1.0, 0.5, 0.8], 86, 0.12);

      // Glowing avenue strips
      for (var st = 0; st < 7; st++) {
        var strip = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 26), glowMaterial(clothColor(accent, 0.9), 0.62));
        strip.position.set(-5.2, 0.1, 14 - st * 17);
        scene.add(strip);
        var strip2 = strip.clone();
        strip2.position.x = 5.2;
        scene.add(strip2);
      }
      addParticles({ seed: 41, count: 140, min: [-40, 2, -100], max: [40, 46, 58], color: clothColor(accent, 1.0), size: 1.7, opacity: 0.45 });
      addParticles({ seed: 42, count: 70, min: [-26, 2, -30], max: [26, 18, 60], color: [1.0, 0.6, 0.8], size: 1.4, opacity: 0.3 });
    }

    function buildAuroraPeaks() {
      rig = { target: [0, 26, -30], base: [8, 20, 56], travel: 13, height: 8 };
      sunDir = [-0.42, 0.28, -0.86];
      sunPosition = [-160, 110, -360];
      addSky(SKY_FRAGS["aurora-peaks"], sunDir);

      // Lake / reflective foreground
      var lakeMat = new THREE.ShaderMaterial({
        uniforms: {
          uDeep: { value: vec3.apply(null, hexToVec3(palette.deep)) },
          uMid: { value: vec3.apply(null, hexToVec3(palette.mid)) },
          uHorizon: { value: vec3.apply(null, hexToVec3(palette.horizon)) },
          uAccent: { value: vec3(0.2, 0.95, 0.66) },
          uTime: TIME,
          uHaze: { value: lookHaze }
        },
        vertexShader: "varying vec3 vW; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }",
        fragmentShader: [
          "varying vec3 vW; uniform vec3 uDeep; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uAccent; uniform float uTime; uniform float uHaze;",
          "float h21l(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }",
          "float n2l(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(h21l(i), h21l(i+vec2(1.0,0.0)), u.x), mix(h21l(i+vec2(0.0,1.0)), h21l(i+vec2(1.0,1.0)), u.x), u.y); }",
          "void main(){",
          "  vec2 p = vW.xz;",
          "  float ripple = n2l(vec2(p.x * 0.08 + uTime * 0.015, p.y * 0.22 + uTime * 0.03)) * 0.6 + n2l(vec2(p.x * 0.24, p.y * 0.5 + uTime * 0.02)) * 0.4;",
          "  float dist = length(vW - cameraPosition);",
          "  vec3 col = mix(uDeep, uMid, ripple * 0.8);",
          "  float auroraReflect = smoothstep(0.45, 0.8, ripple) * smoothstep(120.0, 20.0, dist);",
          "  col += uAccent * auroraReflect * 0.5;",
          "  col += uHorizon * 0.25 * smoothstep(0.35, 0.9, ripple) * smoothstep(160.0, 30.0, dist);",
          "  col = mix(col, uHorizon, smoothstep(75.0, 190.0, dist) * (0.65 + 0.3 * uHaze));",
          "  gl_FragColor = vec4(col, 1.0);",
          "}"
        ].join("\n")
      });
      var lakeGeo = new THREE.PlaneGeometry(900, 620);
      lakeGeo.rotateX(-Math.PI / 2);
      var lake = new THREE.Mesh(lakeGeo, lakeMat);
      lake.position.y = 0;
      scene.add(lake);

      // Layered snow ridges
      var ridgeFrag = [
        "varying vec2 vUv; uniform vec3 uRock; uniform vec3 uSnow; uniform vec3 uShadow; uniform vec3 uHorizon; uniform vec3 uAccent; uniform float uSeed; uniform float uHaze;",
        "float h21m(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }",
        "float n2m(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(h21m(i), h21m(i+vec2(1.0,0.0)), u.x), mix(h21m(i+vec2(0.0,1.0)), h21m(i+vec2(1.0,1.0)), u.x), u.y); }",
        "float fbm2m(vec2 p){ float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++){ v += a * n2m(p); p *= 2.03; a *= 0.5; } return v; }",
        "void main(){",
        "  float x = vUv.x;",
        "  float ridge = 0.30 + 0.32 * fbm2m(vec2(x * 3.6 + uSeed, 0.2 + uSeed * 0.11)) + 0.20 * pow(abs(sin((x + uSeed) * 4.712)), 2.0);",
        "  ridge += 0.13 * pow(abs(sin((x + uSeed) * 3.14159)), 2.2);",
        "  if (vUv.y > ridge) discard;",
        "  float t = clamp((vUv.y - (ridge - 0.42)) / 0.42, 0.0, 1.0);",
        "  float strata = fbm2m(vec2(x * 24.0 + uSeed, vUv.y * 5.0 + uSeed));",
        "  float snowLine = smoothstep(0.78, 1.0, t) * 0.85 + smoothstep(0.6, 0.86, fbm2m(vec2(x * 12.0, vUv.y * 4.0 + uSeed))) * 0.35;",
        "  vec3 col = mix(uRock, uShadow, t * 0.55);",
        "  col = mix(col, uSnow, clamp(snowLine, 0.0, 1.0) * 0.55);",
        "  col *= 0.66 + 0.5 * strata;",
        "  col += uAccent * 0.08 * smoothstep(0.55, 0.9, t);",
        "  col = mix(col, uHorizon, (0.08 + 0.22 * uHaze) + (1.0 - t) * 0.10);",
        "  gl_FragColor = vec4(col, 1.0);",
        "}"
      ].join("\n");
      var addRidgeA = function (width, height, z, y, seed, hazeMix, rockK, snowK) {
        var mat = new THREE.ShaderMaterial({
          uniforms: {
            uRock: { value: vec3.apply(null, clothColor(hexToVec3(palette.rock), rockK)) },
            uSnow: { value: vec3.apply(null, clothColor(hexToVec3(palette.snow), snowK)) },
            uShadow: { value: vec3.apply(null, clothColor(hexToVec3(palette.deep), 1.35)) },
            uHorizon: { value: vec3.apply(null, hexToVec3(palette.horizon)) },
            uAccent: { value: vec3(0.2, 0.9, 0.64) },
            uSeed: { value: seed },
            uHaze: { value: lookHaze * hazeMix }
          },
          vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
          fragmentShader: ridgeFrag,
          transparent: true, depthWrite: false, side: THREE.DoubleSide
        });
        var mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
        mesh.position.set(0, y, z);
        mesh.renderOrder = 2;
        scene.add(mesh);
      };
      addRidgeA(900, 86, -235, 36, 2.7, 0.8, 0.26, 0.28);
      addRidgeA(700, 66, -170, 26, 5.9, 0.5, 0.4, 0.42);
      addRidgeA(520, 48, -112, 18, 9.3, 0.3, 0.52, 0.56);

      // Beacon crystal and rings near the lake
      var group = new THREE.Group();
      group.position.set(-17, 0, -44);
      var crystal = new THREE.Mesh(new THREE.OctahedronGeometry(4.2, 0), surfaceMaterial("#b8fff0", "#6dffc8"));
      crystal.position.y = 15;
      crystal.rotation.y = 0.6;
      group.add(crystal);
      var halo = new THREE.Mesh(new THREE.TorusGeometry(8.8, 0.22, 8, 64), glowMaterial(clothColor(accent, 0.9), 0.75));
      halo.position.y = 15;
      halo.rotation.x = Math.PI / 2;
      group.add(halo);
      var halo2 = new THREE.Mesh(new THREE.TorusGeometry(11.2, 0.1, 6, 64), glowMaterial([0.7, 1.0, 0.9], 0.5));
      halo2.position.y = 15;
      halo2.rotation.x = Math.PI / 2 + 0.35;
      group.add(halo2);
      // pedestal rocks
      var rockMat = surfaceMaterial("#1a2638", "#8fe8ca");
      var r1 = new THREE.Mesh(new THREE.ConeGeometry(5.5, 10, 7), rockMat);
      r1.position.set(0, 2.2, 0);
      group.add(r1);
      scene.add(group);
      addBillboard([-17, 15, -44], [0.4, 1.0, 0.82], 24, 0.36);
      addBillboard([-17, 15, -44], [0.55, 0.8, 1.0], 48, 0.12);

      addParticles({ seed: 51, count: 160, min: [-52, 2, -40], max: [52, 42, 52], color: [0.75, 0.95, 1.0], size: 1.5, opacity: 0.5 });
      addParticles({ seed: 52, count: 60, min: [-30, 3, -60], max: [30, 30, 10], color: [0.4, 1.0, 0.75], size: 2.0, opacity: 0.3 });
    }

    if (TEMPLATE === "golden-plains") buildGoldenPlains();
    else if (TEMPLATE === "neon-horizon") buildNeonHorizon();
    else if (TEMPLATE === "aurora-peaks") buildAuroraPeaks();
    else buildCloudSea();

    // ─── Camera ──────────────────────────────────────────────────────────
    var tmpPos = new THREE.Vector3();
    var tmpLook = new THREE.Vector3();
    var UP = [0, 1, 0];

    function presetCamera(preset, intensity, u, baseFov) {
      var t = rig.target, b = rig.base;
      var vx = b[0] - t[0], vy = b[1] - t[1], vz = b[2] - t[2];
      var pos = [b[0], b[1], b[2]];
      var look = [t[0], t[1], t[2]];
      var fov = baseFov || 38;
      var k = intensity * (W < H ? 0.62 : 1);
      var e = smoothstep(0, 1, u);
      if (preset === "orbit") {
        var ang = (-0.34 + 0.68 * e) * k;
        var ca = Math.cos(ang), sa = Math.sin(ang);
        pos = [t[0] + vx * ca + vz * sa, t[1] + vy + 1.5 * Math.sin(u * Math.PI) * k, t[2] + vz * ca - vx * sa];
        fov = 38 + 4 * Math.sin(u * Math.PI) * k;
      } else if (preset === "pull-back") {
        pos = [b[0] + vx * 0.42 * e * k, b[1] + 1.8 * e * k, b[2] + vz * 0.42 * e * k];
        look = [t[0], t[1] - 1.4 * e, t[2]];
      } else if (preset === "crane-up") {
        pos = [b[0] - vx * 0.06 * e * k, b[1] + rig.height * (0.9 * e - 0.35) * k, b[2] - vz * 0.06 * e * k];
        look = [t[0], t[1] - 4.5 * e * k, t[2]];
        fov = 38 - 2 * e;
      } else if (preset === "crane-down") {
        pos = [b[0] + vx * 0.05 * e * k, b[1] + rig.height * (0.35 - 0.85 * e) * k, b[2] + vz * 0.05 * e * k];
        look = [t[0], t[1] + 4.0 * e, t[2]];
      } else if (preset === "track-left" || preset === "track-right") {
        var hlen = Math.sqrt(vx * vx + vz * vz) || 1;
        var fx = -vx / hlen, fz = -vz / hlen;
        var rx = -fz, rz = fx;
        var dir = preset === "track-left" ? -1 : 1;
        var slide = (0.55 - 1.0 * e) * rig.travel * dir * k;
        pos = [b[0] + rx * slide, b[1] + 0.5 * k, b[2] + rz * slide];
        look = [t[0] + rx * slide * 0.35, t[1] - 1.0 * k, t[2] + rz * slide * 0.35];
        fov = 38 - 1.5 * e;
      } else if (preset === "drone-forward") {
        var hlen2 = Math.sqrt(vx * vx + vz * vz) || 1;
        var fx2 = -vx / hlen2, fz2 = -vz / hlen2;
        var adv = (0.2 + e * 0.85) * rig.travel * k;
        pos = [b[0] + fx2 * adv, b[1] - 2.2 * e * k, b[2] + fz2 * adv];
        look = [t[0] + fx2 * adv * 0.45, t[1] - 0.5, t[2] + fz2 * adv * 0.45];
        fov = 40 + 2.5 * e * k;
      } else if (preset === "tilt-up") {
        pos = [b[0] + 0.8 * Math.sin(u * 2.2) * k, b[1], b[2]];
        look = [t[0], t[1] + 30 * e * k, t[2] - 6 * e * k];
        fov = 39;
      } else if (preset === "static") {
        pos = [b[0] + Math.sin(u * 1.8 + 0.4) * 0.7 * k, b[1] + Math.sin(u * 1.3) * 0.35 * k, b[2] + Math.cos(u * 1.1) * 0.4 * k];
        look = [t[0], t[1], t[2]];
      } else {
        // push-in
        pos = [b[0] + vx * 0.30 * k, b[1] + 1.2 * e * k, b[2] + vz * 0.30 * k];
        look = [t[0], t[1] + 1.0 * e, t[2]];
        fov = 40 - 5 * e * k;
      }
      return { pos: pos, look: look, fov: fov };
    }

    var _kfIndex = 0;
    var _kfU = 0;
    function keyframeCamera(keyframes, u) {
      var list = keyframes;
      var a = list[0], b = list[list.length - 1];
      for (var i = 0; i < list.length - 1; i++) {
        if (u >= list[i].at && u <= list[i + 1].at) { a = list[i]; b = list[i + 1]; break; }
      }
      var span = Math.max(0.0001, b.at - a.at);
      var t = smoothstep(0, 1, clamp((u - a.at) / span, 0, 1));
      return {
        pos: [lerp(a.position[0], b.position[0], t), lerp(a.position[1], b.position[1], t), lerp(a.position[2], b.position[2], t)],
        look: [lerp(a.lookAt[0], b.lookAt[0], t), lerp(a.lookAt[1], b.lookAt[1], t), lerp(a.lookAt[2], b.lookAt[2], t)],
        fov: lerp(a.fov == null ? 38 : a.fov, b.fov == null ? 38 : b.fov, t)
      };
    }

    var shotStarts = [];
    (function () {
      var acc = 0;
      for (var i = 0; i < SHOTS.length; i++) { shotStarts.push(acc); acc += Math.max(0.5, Number(SHOTS[i].durationSeconds) || 4); }
    })();

    function activeShotAt(seconds) {
      var t = clamp(seconds, 0, Math.max(0.001, DURATION - 0.0001));
      var idx = SHOTS.length - 1;
      for (var i = 0; i < SHOTS.length; i++) {
        var start = shotStarts[i];
        var end = i + 1 < SHOTS.length ? shotStarts[i + 1] : DURATION;
        if (t >= start && t < end) { idx = i; break; }
      }
      var startT = shotStarts[idx] || 0;
      var dur = Math.max(0.5, (idx + 1 < SHOTS.length ? shotStarts[idx + 1] : DURATION) - startT);
      return { index: idx, start: startT, dur: dur, local: t - startT, u: clamp((t - startT) / dur, 0, 1) };
    }

    // ─── Overlay ─────────────────────────────────────────────────────────
    var overlayEls = {
      wrap: document.getElementById("cine-title-wrap"),
      kicker: document.getElementById("cine-kicker"),
      title: document.getElementById("cine-title"),
      subtitle: document.getElementById("cine-subtitle"),
      rule: document.getElementById("cine-rule"),
      credit: document.getElementById("cine-credit")
    };
    if (overlayEls.kicker) overlayEls.kicker.textContent = (DATA.kicker || "A CINEMATIC SCENE").toUpperCase();
    if (overlayEls.title) overlayEls.title.textContent = DATA.title || "";
    if (overlayEls.subtitle) overlayEls.subtitle.textContent = DATA.subtitle || "";
    function updateOverlay(t) {
      if (!overlayEls.wrap) return;
      var hasText = Boolean(DATA.title);
      if (!hasText) { overlayEls.wrap.style.display = "none"; if (overlayEls.credit) overlayEls.credit.style.opacity = "0.55"; return; }
      var holdEnd = Math.max(2.2, Math.min(5.4, DURATION * 0.5, DURATION - 1.8));
      var fadeOut = 1 - smoothstep(holdEnd, holdEnd + 0.9, t);
      var inK = smoothstep(0.35, 1.15, t);
      var inT = smoothstep(0.55, 1.55, t);
      var inS = smoothstep(0.95, 2.0, t);
      overlayEls.kicker.style.opacity = (inK * fadeOut * 0.95).toFixed(3);
      overlayEls.kicker.style.transform = "translateY(" + ((1 - inK) * 10).toFixed(2) + "px)";
      overlayEls.title.style.opacity = (inT * fadeOut).toFixed(3);
      overlayEls.title.style.transform = "translateY(" + ((1 - inT) * 26).toFixed(2) + "px)";
      overlayEls.subtitle.style.opacity = (inS * fadeOut * 0.9).toFixed(3);
      overlayEls.subtitle.style.transform = "translateY(" + ((1 - inS) * 12).toFixed(2) + "px)";
      if (overlayEls.rule) overlayEls.rule.style.opacity = (inK * fadeOut).toFixed(3);
      if (overlayEls.credit) overlayEls.credit.style.opacity = (0.42 * Math.max(0.15, fadeOut)).toFixed(3);
    }

    // ─── Per-frame render ────────────────────────────────────────────────
    var sunWorld = new THREE.Vector3();
    function renderAt(seconds) {
      var t = clamp(Number(seconds) || 0, 0, DURATION);
      TIME.value = t;
      var shot = activeShotAt(t);
      var shotSpec = SHOTS[shot.index] || SHOTS[0];
      var cam;
      if (Array.isArray(shotSpec.keyframes) && shotSpec.keyframes.length >= 2) {
        cam = keyframeCamera(shotSpec.keyframes, shot.u);
      } else {
        cam = presetCamera(shotSpec.cameraPreset || "push-in", clamp(Number(shotSpec.cameraIntensity) || 1, 0.4, 1.6), shot.u, Number(shotSpec.fov) || 38);
      }
      camera.position.set(cam.pos[0], cam.pos[1], cam.pos[2]);
      tmpLook.set(cam.look[0], cam.look[1], cam.look[2]);
      camera.lookAt(tmpLook);
      var nextFov = clamp(Number(cam.fov) || 38, 20, 75);
      if (Math.abs(camera.fov - nextFov) > 0.001) { camera.fov = nextFov; camera.updateProjectionMatrix(); }

      // Fade-through transitions and opening/closing fades.
      var fade = 1;
      var first = shot.index === 0;
      var last = shot.index === SHOTS.length - 1;
      if (first) fade *= smoothstep(0.0, 0.7, t + 0.001);
      if (shot.index > 0) {
        if (shotSpec.transition !== "cut") fade *= smoothstep(0.0, 0.42, shot.local + 0.0001);
      }
      var nextFade = last || SHOTS[shot.index + 1].transition !== "cut";
      if (nextFade) fade *= 1 - smoothstep(shot.dur - 0.5, shot.dur, shot.local);
      if (last) fade *= 1 - smoothstep(DURATION - 0.7, DURATION, t);
      postUniforms.uFade.value = clamp(fade, 0, 1);

      // Project the sun/moon into screen space for the god-ray pass.
      sunWorld.set(sunPosition[0], sunPosition[1], sunPosition[2]);
      var sunNdc = sunWorld.clone().project(camera);
      var inFront = sunNdc.z > -1 && sunNdc.z < 1;
      postUniforms.uSun.value.set(clamp(sunNdc.x * 0.5 + 0.5, -0.35, 1.35), clamp(sunNdc.y * 0.5 + 0.5, -0.35, 1.35));
      postUniforms.uSunStrength.value = inFront ? 1 : 0;

      for (var b = 0; b < billboards.length; b++) billboards[b].quaternion.copy(camera.quaternion);

      updateOverlay(t);

      renderer.setRenderTarget(targetRT);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.clear();
      renderer.render(postScene, postCamera);
    }

    STUDIO.onFrame(function (seconds) {
      try { renderAt(seconds); } catch (err) { root.__IMAGINEER_ERROR__ = String((err && err.stack) || err); }
    });
    renderAt(0);
  } catch (error) {
    root.__IMAGINEER_ERROR__ = String((error && error.stack) || error);
    console.error("[cinematic-scene]", error);
  }
})();
`;
