import { describe, expect, it } from "vitest";
import {
  BROWSER_STUDIO_LIMITS,
  STUDIO_CSP,
  buildBrowserStudioHtml,
  type BrowserStudioFiles,
  type BrowserStudioSpec,
  type StudioPackage,
} from "./html";
import { STUDIO_PROMPT_DOCS, STUDIO_RUNTIME_DOCS, STUDIO_RUNTIME_JS } from "./runtime-source";

const baseFiles: BrowserStudioFiles = {
  html: '<div id="hello">Hello</div>',
  css: "#hello { color: red; }",
  js:
    "window.STUDIO.onFrame(function (seconds, progress) {" +
    "document.getElementById('hello').textContent = String(progress);" +
    "});",
};

const baseSpec: BrowserStudioSpec = {
  title: "Test Scene",
  subtitle: "A unit test scene",
  durationSeconds: 6,
  width: 1920,
  height: 1080,
  fps: 30,
  packages: [],
};

function build(
  specOverrides: Partial<BrowserStudioSpec> = {},
  filesOverrides: Partial<BrowserStudioFiles> = {},
) {
  return buildBrowserStudioHtml({
    files: { ...baseFiles, ...filesOverrides },
    spec: { ...baseSpec, ...specOverrides },
  });
}

/** Extracts and parses the embedded `window.__STUDIO_SPEC__ = {...}` object. */
function embeddedSpec(html: string): Record<string, unknown> {
  const marker = "window.__STUDIO_SPEC__ = ";
  const start = html.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  const jsonStart = start + marker.length;
  const jsonEnd = html.indexOf(";</script>", jsonStart);
  expect(jsonEnd).toBeGreaterThan(jsonStart);
  return JSON.parse(html.slice(jsonStart, jsonEnd)) as Record<string, unknown>;
}

/** Counts builder-owned script blocks (`<script data-studio=...>`). */
function scriptOpenings(html: string): number {
  return (html.match(/<script data-studio=/g) ?? []).length;
}
/** Counts real closing tags; escaped ``<\/script>` inside user code is not a tag. */
function scriptClosings(html: string): number {
  return (html.match(/<\/script>/g) ?? []).length;
}

describe("Browser Studio runtime source", () => {
  it("exports the runtime plus prompt docs under both names the agent imports", () => {
    expect(typeof STUDIO_RUNTIME_JS).toBe("string");
    expect(STUDIO_RUNTIME_JS.length).toBeGreaterThan(3000);
    expect(STUDIO_PROMPT_DOCS).toBe(STUDIO_RUNTIME_DOCS);
    expect(STUDIO_PROMPT_DOCS).toContain("STUDIO.onFrame");
    expect(STUDIO_RUNTIME_JS).not.toContain("</script");
  });

  it("implements the frame contract (ready flag, callbacks, GSAP, CSS animations, imagineer:frame)", () => {
    // Readiness handshake.
    expect(STUDIO_RUNTIME_JS).toContain("root.__IMAGINEER_READY__ = false");
    // Public API.
    expect(STUDIO_RUNTIME_JS).toContain("root.STUDIO = studio");
    expect(STUDIO_RUNTIME_JS).toContain("onFrame: onFrame");
    expect(STUDIO_RUNTIME_JS).toContain("seek: seek");
    expect(STUDIO_RUNTIME_JS).toContain("root.__STUDIO_START__ = start");
    // Frame event + globals.
    expect(STUDIO_RUNTIME_JS).toContain(
      'document.addEventListener("imagineer:frame", onFrameEvent)',
    );
    expect(STUDIO_RUNTIME_JS).toContain("root.__IMAGINEER_FRAME__ = detail.frame");
    expect(STUDIO_RUNTIME_JS).toContain("root.__IMAGINEER_SECONDS__ = seconds");
    // GSAP timelines.
    expect(STUDIO_RUNTIME_JS).toContain("root.__timelines");
    expect(STUDIO_RUNTIME_JS).toContain("timeline.seek(seconds)");
    // CSS / WAAPI animations.
    expect(STUDIO_RUNTIME_JS).toContain("document.getAnimations()");
    expect(STUDIO_RUNTIME_JS).toContain("animation.pause()");
    expect(STUDIO_RUNTIME_JS).toContain("animation.currentTime = time");
    // Error routing.
    expect(STUDIO_RUNTIME_JS).toContain("root.__IMAGINEER_ERROR__ = message");
    // Preview loop.
    expect(STUDIO_RUNTIME_JS).toContain("requestAnimationFrame(previewTick)");
    expect(STUDIO_RUNTIME_JS).toContain('root.__STUDIO_RUNTIME_VERSION__ = "1.0.0"');
  });
});

describe("buildBrowserStudioHtml — document structure", () => {
  it("builds a self-contained document with the locked CSP and base CSS", () => {
    const built = build();
    const { html } = built;

    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain(
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'\">",
    );
    // CSP string is exported verbatim and blocks networking.
    expect(STUDIO_CSP).toBe(
      "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'",
    );
    expect(STUDIO_CSP).toContain("connect-src 'none'");
    expect(html).toContain("html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden");
    expect(html).toContain(
      '<script data-studio="spec">window.__IMAGINEER_READY__ = false; window.__STUDIO_SPEC__ = {',
    );
    expect(html).toContain("window.__STUDIO_START__(); window.__IMAGINEER_READY__ = true;");
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
    expect(built.htmlBytes).toBe(new TextEncoder().encode(html).length);
    expect(built.packages).toEqual([]);
  });

  it("injects spec, runtime, user CSS, HTML, JS and boot script in the contracted order", () => {
    const { html } = build({ packages: ["gsap"] });
    const specAt = html.indexOf('data-studio="spec"');
    const runtimeAt = html.indexOf('data-studio="runtime"');
    const gsapAt = html.indexOf('data-studio="package-gsap"');
    const userCssAt = html.indexOf('data-studio="user">#hello { color: red; }');
    const userHtmlAt = html.indexOf('<div id="hello">Hello</div>');
    const userJsAt = html.indexOf("window.STUDIO.onFrame");
    const bootAt = html.lastIndexOf("window.__STUDIO_START__()");

    expect(specAt).toBeGreaterThan(-1);
    expect(runtimeAt).toBeGreaterThan(specAt);
    expect(gsapAt).toBeGreaterThan(runtimeAt);
    expect(userCssAt).toBeGreaterThan(gsapAt);
    expect(userHtmlAt).toBeGreaterThan(userCssAt);
    expect(userJsAt).toBeGreaterThan(userHtmlAt);
    expect(bootAt).toBeGreaterThan(userJsAt);
    expect(html.indexOf('data-studio="spec">window.__IMAGINEER_READY__ = false;')).toBeGreaterThan(
      -1,
    );
  });

  it("injects allowlisted package runtimes in canonical order and de-duplicates them", () => {
    const built = build({ packages: ["three", "gsap", "react", "gsap", "three"] });
    expect(built.packages).toEqual(["gsap", "three", "react"]);
    const gsapAt = built.html.indexOf('data-studio="package-gsap"');
    const threeAt = built.html.indexOf('data-studio="package-three"');
    const reactAt = built.html.indexOf('data-studio="package-react"');
    expect(gsapAt).toBeGreaterThan(-1);
    expect(threeAt).toBeGreaterThan(gsapAt);
    expect(reactAt).toBeGreaterThan(threeAt);
    // Real vendored code is embedded, not stubs.
    expect(built.html).toContain("GreenSock");
    expect(built.html).toContain("var THREE=");
    expect(built.html).toContain("window.React=");
    expect(built.html).toContain("window.ReactDOM=");
    expect(built.html).toContain("createRoot");
    expect(built.html).toContain("flushSync");
    // All package runtimes load before user code.
    expect(built.html.indexOf("window.STUDIO.onFrame")).toBeGreaterThan(reactAt);
    // No package requested => no vendor scripts at all.
    expect(build().html).not.toContain('data-studio="package-');
    // Package order does not depend on request order.
    const reversed = build({ packages: ["react", "three", "gsap"] });
    expect(reversed.packages).toEqual(["gsap", "three", "react"]);
    expect(reversed.html.indexOf("package-gsap")).toBeLessThan(
      reversed.html.indexOf("package-three"),
    );
    expect(reversed.html.indexOf("package-three")).toBeLessThan(
      reversed.html.indexOf("package-react"),
    );
  });

  it("injects the vendored PixiJS and Anime.js runtimes when requested", () => {
    const built = build({ packages: ["anime", "pixi"] });
    expect(built.packages).toEqual(["pixi", "anime"]);
    const pixiAt = built.html.indexOf('data-studio="package-pixi"');
    const animeAt = built.html.indexOf('data-studio="package-anime"');
    const userAt = built.html.indexOf("window.STUDIO.onFrame");
    expect(pixiAt).toBeGreaterThan(-1);
    expect(animeAt).toBeGreaterThan(pixiAt);
    expect(userAt).toBeGreaterThan(animeAt);
    // Real vendored browser builds, not stubs.
    expect(built.html).toContain("var PIXI=");
    expect(built.html).toContain("createTimeline");
    expect(built.html).toContain("PixiJS 7.4.3");
    expect(built.html).toContain("Anime.js");
    expect(built.htmlBytes).toBeLessThan(BROWSER_STUDIO_LIMITS.maxHtmlBytes);
  });

  it("keeps total document size modest for normal scenes and well under the scene-core 10 MB limit", () => {
    expect(build().htmlBytes).toBeLessThan(150_000);
    const withGsap = build({ packages: ["gsap"] });
    expect(withGsap.htmlBytes).toBeLessThan(400_000);
    const withThree = build({ packages: ["three"] });
    expect(withThree.htmlBytes).toBeLessThan(BROWSER_STUDIO_LIMITS.maxHtmlBytes);
    expect(withThree.htmlBytes).toBeGreaterThan(600_000);
    expect(BROWSER_STUDIO_LIMITS.maxHtmlBytes).toBeLessThan(10 * 1024 * 1024);
  });
});

describe("buildBrowserStudioHtml — escaping and injection safety", () => {
  it("embeds the spec as JSON with `<` escaped and never breaks out of the spec script", () => {
    const evilTitle = "</script><script>window.pwned = true</script>";
    const evilData = {
      note: "</script><img src=x onerror=window.pwned=true>",
      nested: { markup: "<b>bold</b>", closing: "</SCRIPT>" },
    };
    const built = build({ title: evilTitle, data: evilData });
    const spec = embeddedSpec(built.html);

    expect(spec.title).toBe(evilTitle);
    expect(spec.data).toEqual(evilData);
    expect(built.html).not.toContain("<script>window.pwned = true</script>");
    expect(built.html).toContain("\\u003c/script>");
    // The <title> element is HTML-escaped.
    expect(built.html).toContain(
      "<title>&lt;/script&gt;&lt;script&gt;window.pwned = true&lt;/script&gt;</title>",
    );
    // Every builder-owned script block is closed exactly once and nothing user-controlled breaks out.
    expect(scriptClosings(built.html)).toBe(scriptOpenings(built.html));
  });

  it("embeds user JS/CSS safely without letting a literal closing tag end the block", () => {
    const js =
      'var marker = "</script><script>window.pwned = true</script>"; window.__JS_MARKER__ = marker;';
    const css = "/* </style><script>window.pwned = true */ #hello { color: red; }";
    const built = build({}, { js, css });
    expect(built.html).not.toContain("</script><script>window.pwned = true");
    expect(built.html).toContain("<\\/script><script>window.pwned = true<\\/script>");
    expect(built.html).toContain("<\\/style><script>window.pwned = true */ #hello");
    // The escaped user code still ends up inside its own script/style blocks; no extra real
    // closing tags were created for the parser.
    expect(scriptClosings(built.html)).toBe(scriptOpenings(built.html));
    expect(built.html.indexOf("window.__JS_MARKER__ = marker;")).toBeGreaterThan(-1);
  });

  it("normalizes the spec (trim/length caps, rounding, preview flag, canonical packages)", () => {
    const spec = embeddedSpec(
      build({
        title: "  Padded title  ",
        subtitle: "  padded subtitle  ",
        width: 1920.4,
        height: 1080.6,
        fps: 29.97,
        durationSeconds: 99999,
        preview: true,
        packages: ["react", "react"],
        data: { a: 1, b: "x", nested: { ok: true } },
      }).html,
    );
    expect(spec.title).toBe("Padded title");
    expect(spec.subtitle).toBe("padded subtitle");
    expect(spec.width).toBe(1920);
    expect(spec.height).toBe(1081);
    expect(spec.fps).toBe(30);
    expect(spec.durationSeconds).toBe(BROWSER_STUDIO_LIMITS.maxDurationSeconds);
    expect(spec.preview).toBe(true);
    expect(spec.packages).toEqual(["react"]);
    expect(spec.data).toEqual({ a: 1, b: "x", nested: { ok: true } });

    // Long titles are capped.
    const long = "x".repeat(500);
    const capped = embeddedSpec(build({ title: long, subtitle: long }).html);
    expect(String(capped.title)).toHaveLength(BROWSER_STUDIO_LIMITS.maxTitleChars);
    expect(String(capped.subtitle)).toHaveLength(BROWSER_STUDIO_LIMITS.maxSubtitleChars);

    // preview defaults to false.
    expect(embeddedSpec(build().html).preview).toBe(false);
    expect(embeddedSpec(build({ preview: false }).html).preview).toBe(false);
  });

  it("does not mutate its inputs", () => {
    const files = { ...baseFiles };
    const spec: BrowserStudioSpec = { ...baseSpec, packages: ["gsap"], data: { keep: [1, 2, 3] } };
    const snapshotSpec = JSON.stringify(spec);
    const snapshotFiles = JSON.stringify(files);
    buildBrowserStudioHtml({ files, spec });
    expect(JSON.stringify(spec)).toBe(snapshotSpec);
    expect(JSON.stringify(files)).toBe(snapshotFiles);
  });
});

describe("buildBrowserStudioHtml — rejection of unsafe / invalid input", () => {
  const reject = (
    pattern: RegExp,
    specOverrides: Partial<BrowserStudioSpec> = {},
    filesOverrides: Partial<BrowserStudioFiles> = {},
  ) => {
    expect(() => build(specOverrides, filesOverrides)).toThrow(pattern);
  };

  it("rejects external http/https URLs in html, css and js", () => {
    reject(/external URL/i, {}, { html: '<img src="https://cdn.example.com/hero.png">' });
    reject(/external URL/i, {}, { html: '<a href="http://example.com">x</a>' });
    reject(
      /external URL/i,
      {},
      { css: "body { background: url(https://cdn.example.com/bg.png); }" },
    );
    reject(/external URL/i, {}, { css: ".x { background: url('http://example.com/x.png'); }" });
    reject(/external URL/i, {}, { js: 'fetch("https://api.example.com/data");' });
    // Standard XML namespace URIs are DOM identifiers, not network references.
    expect(() =>
      buildBrowserStudioHtml({
        files: {
          html: '<div id="s"></div>',
          css: "",
          js: 'const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); document.getElementById("s").appendChild(svg);',
        },
        spec: {
          title: "t",
          subtitle: "",
          durationSeconds: 3,
          width: 1920,
          height: 1080,
          fps: 30,
          packages: [],
        },
      }),
    ).not.toThrow();
    reject(/external URL/i, {}, { js: 'const u = "http://www.w3.org/2000/svg.evil.example/x";' });
    // A URL in a comment is not a network reference (comments are screened out).
    expect(() =>
      buildBrowserStudioHtml({
        files: {
          html: '<div id="s"></div>',
          css: "/* no https://example.com/bg.png here */",
          js: "// see https://example.com/docs\nwindow.__X__ = 1;",
        },
        spec: {
          title: "t",
          subtitle: "",
          durationSeconds: 3,
          width: 1920,
          height: 1080,
          fps: 30,
          packages: [],
        },
      }),
    ).not.toThrow();
    // URL strings in executable code are still rejected.
    reject(
      /external URL/i,
      {},
      { js: 'const endpoint = "https://api.example.com/data"; fetch(endpoint);' },
    );
  });

  it("rejects protocol-relative and javascript: URLs, and other active references", () => {
    reject(/protocol-relative URL/i, {}, { html: '<img src="//cdn.example.com/x.png">' });
    reject(
      /protocol-relative URL/i,
      {},
      { css: "body { background: url(//cdn.example.com/x.png); }" },
    );
    reject(/protocol-relative URL/i, {}, { js: 'var u = "//cdn.example.com/app.js";' });
    reject(/javascript: URLs/i, {}, { html: '<a href="javascript:alert(1)">x</a>' });
    reject(/javascript: URLs/i, {}, { css: '.x { background: url("javascript:alert(1)"); }' });
  });

  it("rejects external scripts, links, embeds, document wrappers and @import", () => {
    reject(
      /<script src=\.\.\.>/i,
      {},
      { html: '<script src="https://cdn.example.com/lib.js"></script>' },
    );
    reject(/<script src=\.\.\.>/i, {}, { html: '<script src="app.js"></script>' });
    reject(
      /<link> tags/i,
      {},
      { html: '<link rel="stylesheet" href="https://cdn.example.com/x.css">' },
    );
    reject(/<link> tags/i, {}, { html: '<link rel="stylesheet" href="app.css">' });
    reject(/<iframe>/i, {}, { html: '<iframe src="data:text/html,<h1>x</h1>"></iframe>' });
    reject(/<iframe>/i, {}, { html: '<object data="data:text/html,x"></object>' });
    reject(/<iframe>/i, {}, { html: '<embed src="data:text/html,x">' });
    reject(/<iframe>/i, {}, { html: '<base href="data:text/html,">' });
    reject(
      /body markup snippet/i,
      {},
      { html: "<!doctype html><html><body><div>x</div></body></html>" },
    );
    reject(/body markup snippet/i, {}, { html: "<body><div>x</div></body>" });
    reject(/body markup snippet/i, {}, { html: "<html><div>x</div></html>" });
    reject(/@import/i, {}, { html: "<style>@import url(data:text/css,body{});</style>" });
    reject(/@import/i, {}, { css: '@import url("data:text/css,body{}");' });
  });

  it("rejects ES module syntax in user JS", () => {
    reject(/import syntax/i, {}, { js: 'import x from "./x.js"; window.__X__ = x;' });
    reject(/import syntax/i, {}, { js: 'import "./x.js";' });
    reject(
      /import syntax/i,
      {},
      { js: 'const m = await import("data:text/javascript,export default 1");' },
    );
    reject(/import syntax/i, {}, { js: "console.log(import.meta.url);" });
    reject(/export syntax/i, {}, { js: "export default function scene() {}" });
    reject(/export syntax/i, {}, { js: "const a = 1; export { a };" });
  });

  it("rejects packages outside the allowlist and malformed package lists", () => {
    reject(
      /unsupported package "framer-motion"\. Allowed packages: gsap, three, react, pixi, anime\./i,
      // @ts-expect-error deliberate invalid package
      { packages: ["framer-motion"] },
    );
    reject(/unsupported package/i, { packages: ["gsap", "jquery"] as unknown as StudioPackage[] });
    reject(/spec\.packages must be an array/i, { packages: "gsap" as unknown as StudioPackage[] });
    reject(/spec\.packages must be an array/i, {
      packages: { gsap: true } as unknown as StudioPackage[],
    });
  });

  it("rejects non-string files and malformed inputs", () => {
    reject(/files\.js must be a string/i, {}, { js: 42 as unknown as string });
    reject(/files\.css must be a string/i, {}, { css: null as unknown as string });
    reject(
      /files\.html must be a string/i,
      {},
      { html: { toString: () => "<div>x</div>" } as unknown as string },
    );
    expect(() =>
      buildBrowserStudioHtml({ files: [] as unknown as BrowserStudioFiles, spec: baseSpec }),
    ).toThrow(/files must be an object/i);
    expect(() =>
      buildBrowserStudioHtml({ files: baseFiles, spec: undefined as unknown as BrowserStudioSpec }),
    ).toThrow(/spec must be an object/i);
    expect(() =>
      buildBrowserStudioHtml(
        undefined as unknown as { files: BrowserStudioFiles; spec: BrowserStudioSpec },
      ),
    ).toThrow(/requires an object with files and spec/i);
  });

  it("rejects invalid spec fields", () => {
    reject(/spec\.title must be a string/i, { title: 123 as unknown as string });
    reject(/spec\.subtitle must be a string/i, { subtitle: 123 as unknown as string });
    reject(/durationSeconds must be a positive finite number/i, { durationSeconds: 0 });
    reject(/durationSeconds must be a positive finite number/i, { durationSeconds: -5 });
    reject(/durationSeconds must be a positive finite number/i, { durationSeconds: Number.NaN });
    reject(/durationSeconds must be a positive finite number/i, {
      durationSeconds: Number.POSITIVE_INFINITY,
    });
    reject(/width must be an integer between 16 and 7680/i, { width: 0 });
    reject(/width must be an integer between 16 and 7680/i, { width: 20000 });
    reject(/height must be an integer between 16 and 4320/i, { height: 1 });
    reject(/height must be an integer between 16 and 4320/i, { height: 99999 });
    reject(/fps must be between 1 and 120/i, { fps: 0 });
    reject(/fps must be between 1 and 120/i, { fps: 240 });
    reject(/fps must be a finite number/i, { fps: Number.NaN });
    reject(/preview must be a boolean/i, { preview: "yes" as unknown as boolean });
    reject(/spec\.data must be a plain JSON object/i, {
      data: [1, 2, 3] as unknown as Record<string, unknown>,
    });
    reject(/spec\.data must be a plain JSON object/i, {
      data: "text" as unknown as Record<string, unknown>,
    });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    reject(/JSON-serializable/i, { data: cyclic });
    reject(/JSON-serializable/i, { data: { big: BigInt(1) } });
    reject(/forbidden key "__proto__"/i, {
      data: JSON.parse('{"nested":{"__proto__":{"polluted":true}}}'),
    });
  });

  it("enforces the combined input cap and the final document cap", () => {
    // 6 MB + 1 byte across files.
    const bigHtml = "<div>" + "a".repeat(BROWSER_STUDIO_LIMITS.maxFilesBytes) + "</div>";
    reject(/files are too large/i, {}, { html: bigHtml });
    // Each file individually small-ish, together over the limit.
    const chunk = "/*" + "x".repeat(2 * 1024 * 1024) + "*/";
    reject(/files are too large/i, {}, { css: chunk, js: chunk, html: chunk + "<div></div>" });
    // Small files but a huge data payload pushes the complete document over 9.5 MB.
    reject(/built document is too large/i, { data: { blob: "y".repeat(10 * 1024 * 1024) } });
    expect(BROWSER_STUDIO_LIMITS.maxFilesBytes).toBe(6 * 1024 * 1024);
  });

  it("accepts empty html/css and non-empty JS (minimal scenes) as well as empty JS", () => {
    const minimal = build({}, { html: "", css: "", js: "window.STUDIO.onFrame(function () {});" });
    expect(minimal.html).toContain("window.STUDIO.onFrame(function () {});");
    expect(minimal.html).not.toContain('data-studio="user">#hello');
    const noJs = build({}, { html: "<div>static</div>", css: "", js: "" });
    expect(noJs.html).toContain("<div>static</div>");
    expect(noJs.html).toContain("window.__STUDIO_START__(); window.__IMAGINEER_READY__ = true;");
    // A scene may legally use only inline HTML/CSS with data: images (no packages).
    const inlineAsset = build(
      {},
      { html: '<img alt="" src="data:image/png;base64,iVBORw0KGgo=">', css: "", js: "" },
    );
    expect(inlineAsset.html).toContain("data:image/png;base64");
  });
});
