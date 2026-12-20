import { describe, expect, it } from "vitest";
import {
  BROWSER_STUDIO_LIMITS,
  buildBrowserStudioHtml,
  type BrowserStudioFiles,
  type StudioPackage,
} from "./html";
import { BROWSER_STUDIO_TEMPLATES, getBrowserStudioTemplate } from "./templates";

const EXPECTED_IDS = [
  "stick-figure",
  "kinetic-typography",
  "infographic",
  "whiteboard",
  "two-d-character",
  "svg-canvas",
  "three-scene",
  "cinematic",
] as const;

const EXPECTED_PACKAGES: Record<string, StudioPackage[]> = {
  "stick-figure": [],
  "kinetic-typography": ["gsap"],
  infographic: [],
  whiteboard: [],
  "two-d-character": [],
  "svg-canvas": [],
  "three-scene": ["three"],
  cinematic: [],
};

function buildTemplate(
  id: string,
  opts: {
    durationSeconds?: number;
    width?: number;
    height?: number;
    fps?: number;
    preview?: boolean;
  } = {},
) {
  const template = getBrowserStudioTemplate(id);
  if (!template) throw new Error(`missing template ${id}`);
  const files = template.build();
  return buildBrowserStudioHtml({
    files,
    spec: {
      title: template.defaultTitle,
      subtitle: template.defaultSubtitle,
      durationSeconds: opts.durationSeconds ?? template.defaultDurationSeconds,
      width: opts.width ?? 1920,
      height: opts.height ?? 1080,
      fps: opts.fps ?? 30,
      packages: template.packages,
      preview: opts.preview ?? false,
      data: {},
    },
  });
}

function expectSafeFiles(id: string, files: BrowserStudioFiles) {
  expect(typeof files.html, `${id}.html`).toBe("string");
  expect(typeof files.css, `${id}.css`).toBe("string");
  expect(typeof files.js, `${id}.js`).toBe("string");
  expect(files.html.trim().length, `${id} html`).toBeGreaterThan(0);
  expect(files.css.trim().length, `${id} css`).toBeGreaterThan(0);
  expect(files.js.trim().length, `${id} js`).toBeGreaterThan(200);
  // The build-time defaults token was replaced exactly once.
  expect(files.js, `${id} defaults token`).not.toContain("__STUDIO_DEFAULTS__");
  expect(files.js, `${id} defaults embedded`).toContain("var DEFAULTS = {");
  // No external network references or wrappers in authored assets.
  for (const [name, text] of Object.entries(files)) {
    expect(text, `${id}.${name} external URL`).not.toMatch(/\bhttps?:\/\//i);
    expect(text, `${id}.${name} protocol-relative`).not.toMatch(/["'`(]\s*\/\/[a-z0-9-]+\.[a-z]/i);
  }
  expect(files.html, `${id} html wrapper`).not.toMatch(/<(!doctype|html|head|body)\b/i);
  expect(files.html, `${id} script tag`).not.toContain("<script");
  expect(files.html, `${id} link tag`).not.toMatch(/<link\b/i);
  expect(files.html, `${id} iframe`).not.toMatch(/<(iframe|object|embed)\b/i);
  expect(files.js, `${id} module syntax`).not.toMatch(/\b(?:import|export)\s/);
}

describe("Browser Studio template catalogue", () => {
  it("exports all eight original templates in catalogue order with complete metadata", () => {
    expect(BROWSER_STUDIO_TEMPLATES).toHaveLength(8);
    expect(BROWSER_STUDIO_TEMPLATES.map((t) => t.id)).toEqual([...EXPECTED_IDS]);
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const template of BROWSER_STUDIO_TEMPLATES) {
      expect(template.id).toMatch(/^[a-z0-9-]+$/);
      expect(ids.has(template.id)).toBe(false);
      expect(names.has(template.name)).toBe(false);
      ids.add(template.id);
      names.add(template.name);
      expect(template.name.trim().length).toBeGreaterThan(3);
      expect(template.description.trim().length).toBeGreaterThan(40);
      expect(template.description.length).toBeLessThan(600);
      expect(template.category.trim().length).toBeGreaterThan(2);
      expect(template.defaultTitle.trim().length).toBeGreaterThan(2);
      expect(template.defaultTitle.length).toBeLessThanOrEqual(80);
      expect(template.defaultSubtitle.trim().length).toBeGreaterThan(2);
      expect(template.defaultSubtitle.length).toBeLessThanOrEqual(120);
      expect(template.defaultDurationSeconds).toBeGreaterThanOrEqual(3);
      expect(template.defaultDurationSeconds).toBeLessThanOrEqual(12);
      expect(template.packages).toEqual(EXPECTED_PACKAGES[template.id]);
      expect(typeof template.build).toBe("function");
    }
  });

  it("looks templates up by id and returns undefined for unknown or empty ids", () => {
    for (const id of EXPECTED_IDS) {
      const template = getBrowserStudioTemplate(id);
      expect(template).toBeDefined();
      expect(template?.id).toBe(id);
      expect(template).toBe(BROWSER_STUDIO_TEMPLATES.find((t) => t.id === id));
    }
    expect(getBrowserStudioTemplate("does-not-exist")).toBeUndefined();
    expect(getBrowserStudioTemplate("")).toBeUndefined();
    expect(getBrowserStudioTemplate(null as unknown as string)).toBeUndefined();
    expect(getBrowserStudioTemplate(undefined as unknown as string)).toBeUndefined();
  });
});

describe("every template builds clean, safe, self-contained scenes", () => {
  for (const id of EXPECTED_IDS) {
    const template = getBrowserStudioTemplate(id)!;

    it(`${id}: exposes non-empty, safe files and uses the contracted runtime`, () => {
      const files = template.build();
      expectSafeFiles(id, files);
      if (id === "kinetic-typography") {
        expect(files.js).toContain("gsap.timeline");
        expect(files.js).toContain("window.__timelines");
        expect(files.js).toContain("paused: true");
      } else {
        expect(files.js).toContain("S.onFrame");
      }
      expect(files.js).toContain("window.STUDIO");
    });

    it(`${id}: injects exactly its declared package runtimes`, () => {
      const built = buildTemplate(id);
      expect(built.packages).toEqual(EXPECTED_PACKAGES[id]);
      for (const pkg of ["gsap", "three", "react"] as const) {
        const present = built.html.includes(`data-studio="package-${pkg}"`);
        expect(present, `${id} package ${pkg}`).toBe((EXPECTED_PACKAGES[id] ?? []).includes(pkg));
      }
      expect(built.html).toContain("window.__STUDIO_START__(); window.__IMAGINEER_READY__ = true;");
      expect(built.html).toContain('<meta http-equiv="Content-Security-Policy"');
      expect(built.html).toContain("connect-src 'none'");
      // User scene code comes after the runtime.
      expect(built.html.indexOf('data-studio="runtime"')).toBeLessThan(
        built.html.indexOf("window.STUDIO"),
      );
      // The authored HTML snippet is present in the final document.
      const firstMarkup = filesFirstMarkup(template.build());
      expect(built.html).toContain(firstMarkup);
    });

    it(`${id}: builds at 1920x1080 and 1280x720 for durations 3s–12s within the size cap`, () => {
      for (const size of [
        { width: 1920, height: 1080 },
        { width: 1280, height: 720 },
      ]) {
        for (const durationSeconds of [3, 6, 7, 8, 12]) {
          for (const preview of [false, true]) {
            const built = buildTemplate(id, { ...size, durationSeconds, preview, fps: 30 });
            expect(built.htmlBytes).toBeGreaterThan(10_000);
            expect(built.htmlBytes).toBeLessThan(BROWSER_STUDIO_LIMITS.maxHtmlBytes);
            expect(built.htmlBytes).toBeLessThan(10 * 1024 * 1024);
            expect(built.packages).toEqual(EXPECTED_PACKAGES[id]);
            expect(built.html).toContain(`"durationSeconds":${durationSeconds}`);
            expect(built.html).toContain(`"width":${size.width}`);
            expect(built.html).toContain(`"preview":${preview}`);
            if (id === "three-scene") expect(built.htmlBytes).toBeLessThan(1_200_000);
          }
        }
      }
    });

    it(`${id}: accepts title/subtitle/data overrides and embeds them safely`, () => {
      const title = 'Custom <Title> & "quotes"';
      const subtitle = "A subtitle with </script> in it";
      const marker = `marker-${id}-42`;
      const files = template.build({ title, subtitle, data: { customMarker: marker } });
      expect(files.js).toContain("Custom \\u003cTitle>");
      expect(files.js).toContain("\\u003c/script>");
      expect(files.js).toContain(marker);
      expect(files.js).not.toContain("</script>");
      expect(files.html).not.toContain(marker);
      // Build output with overrides still passes the builder and keeps sizes valid.
      const built = buildBrowserStudioHtml({
        files,
        spec: {
          title,
          subtitle,
          durationSeconds: 6,
          width: 1920,
          height: 1080,
          fps: 30,
          packages: template.packages,
          preview: false,
          data: {},
        },
      });
      expect(built.htmlBytes).toBeLessThan(BROWSER_STUDIO_LIMITS.maxHtmlBytes);
      expect(built.html).not.toContain("<script>window.pwned");
      // Builders may be called with no argument and with a partial input.
      expect(() => template.build()).not.toThrow();
      expect(() => template.build({})).not.toThrow();
      expect(() => template.build({ title: "Only a title" })).not.toThrow();
    });
  }
});

describe("template-specific guarantees", () => {
  it("kinetic-typography really uses GSAP and registers a paused timeline", () => {
    const files = getBrowserStudioTemplate("kinetic-typography")!.build();
    expect(files.js).toContain("gsap.timeline({ paused: true");
    expect(files.js).toContain("window.__timelines.main = tl");
    expect(files.js).toContain("tl.to({}, { duration: u }, 0)");
    expect(files.js).toContain('ease: "none"');
  });

  it("three-scene uses a WebGLRenderer with antialias and keeps a Canvas2D fallback", () => {
    const files = getBrowserStudioTemplate("three-scene")!.build();
    expect(files.js).toContain("window.THREE");
    expect(files.js).toContain("WebGLRenderer");
    expect(files.js).toContain("antialias: true");
    expect(files.js).toContain("renderer.setSize(W, H, false)");
    expect(files.js).toContain("renderer.render(scene, camera)");
    expect(files.js).toContain("canvas2d-fallback");
    expect(files.js).toContain("S.onFrame");
    expect(files.js).toContain("drawFallback");
    const built = buildTemplate("three-scene");
    expect(built.html).toContain('data-studio="package-three"');
    expect(built.html).not.toContain('data-studio="package-gsap"');
    expect(built.html).not.toContain('data-studio="package-react"');
  });

  it("canvas templates render with Canvas2D on a spec-sized buffer and ctx.scale/transform to design space", () => {
    for (const id of ["stick-figure", "two-d-character"]) {
      const files = getBrowserStudioTemplate(id)!.build();
      expect(files.js).toContain("canvas.width = W");
      expect(files.js).toContain("canvas.height = H");
      expect(files.js).toContain("ctx.setTransform(k, 0, 0, k, ox, oy)");
      expect(files.html).toContain("<canvas");
      expect(files.js).toContain("onFrame");
    }
    // The whiteboard and infographic use inline SVG.
    for (const id of ["whiteboard", "infographic", "svg-canvas"]) {
      const files = getBrowserStudioTemplate(id)!.build();
      expect(files.html).toContain("<svg");
      expect(files.html).not.toContain("xmlns=");
    }
  });

  it("templates adapt to spec duration through STUDIO.duration/progress and never use wall-clock/random APIs for motion", () => {
    for (const id of EXPECTED_IDS) {
      const files = getBrowserStudioTemplate(id)!.build();
      expect(files.js, `${id} wall clock`).not.toMatch(
        /Date\.now|performance\.now|setInterval|setTimeout|requestAnimationFrame/,
      );
      expect(files.js, `${id} Math.random`).not.toContain("Math.random");
      // Motion is timed from progress (and/or STUDIO.duration), never hard-coded wall time.
      if (id === "kinetic-typography") {
        // The GSAP template is driven entirely by its paused timeline, scaled to STUDIO.duration.
        expect(files.js, `${id} duration`).toContain("S.duration");
      } else {
        expect(files.js, `${id} progress`).toContain("progress");
      }
      expect(files.js, `${id} spec`).toContain("S.spec");
    }
  });

  it("produces different builds for different titles so AI/template edits flow through build()", () => {
    for (const id of EXPECTED_IDS) {
      const template = getBrowserStudioTemplate(id)!;
      const a = template.build({ title: "Alpha Title" });
      const b = template.build({ title: "Beta Title" });
      expect(a.js).not.toBe(b.js);
      expect(a.js).toContain("Alpha Title");
      expect(b.js).toContain("Beta Title");
    }
  });
});

/** First non-empty markup line of the template HTML snippet, for presence checks. */
function filesFirstMarkup(files: BrowserStudioFiles): string {
  const line = files.html
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return (line ?? "").slice(0, 40);
}
