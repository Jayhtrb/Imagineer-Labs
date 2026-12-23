import { describe, expect, it } from "vitest";
import { buildSceneHtml } from "./html";

const base = {
  title: "Water Cycle",
  headline: "The Water Cycle",
  narration: "Water moves through evaporation, condensation and precipitation.",
  sceneIndex: 0,
  sceneCount: 3,
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 150,
};

describe("Wave 1 scene HTML builders", () => {
  it("builds a self-contained Huashu clip with its vendored runtime and grammar", () => {
    const built = buildSceneHtml("huashu.motion", base);
    expect(built.engine).toBe("huashu.motion");
    expect(built.html).toContain("window.CLIP_SPEC");
    expect(built.html).toContain('"grammar":"y5_kinetic_type"');
    expect(built.html).not.toContain("XMLHttpRequest");
    expect(built.htmlBytes).toBeLessThan(10 * 1024 * 1024);
    expect(built.details).toMatchObject({ grammar: "y5_kinetic_type", theme: "poster" });
  });

  it("supports Huashu grammar overrides including finance chart data", () => {
    const built = buildSceneHtml(
      "huashu.motion",
      { ...base, sceneIndex: 1 },
      {
        grammar: "t3_finance_chart",
        theme: "paper",
        chart: {
          title: "Revenue",
          series: [{ label: "FY24", value: 10 }],
          chart: "bar",
          decimals: 1,
        },
      },
    );
    expect(built.html).toContain('"grammar":"t3_finance_chart"');
    expect(built.details).toMatchObject({ grammar: "t3_finance_chart", theme: "paper" });
  });

  it("builds Papercraft, Line Art and HyperFrames documents with their contracts", () => {
    const papercraft = buildSceneHtml("papercraft.scene", base);
    expect(papercraft.html).toContain("window.__PAPERCRAFT_SPEC__");
    expect(papercraft.html).toContain("Papercraft"); // vendored kit comment/identifier
    expect(papercraft.htmlBytes).toBeLessThan(10 * 1024 * 1024);

    const lineart = buildSceneHtml("lineart.animation", base);
    expect(lineart.html).toContain("window.__LINEART_SPEC__");
    expect(lineart.html).toContain("imagineer:frame");
    expect(lineart.htmlBytes).toBeLessThan(10 * 1024 * 1024);

    const hyperframes = buildSceneHtml("hyperframes.render", base);
    expect(hyperframes.html).toContain('data-composition-id="main"');
    expect(hyperframes.html).toContain('data-fps="30"');
    expect(hyperframes.html).toContain('window.__timelines["main"]');
    expect(hyperframes.html).toContain("gsap.timeline({ paused: true })");
    expect(hyperframes.html).not.toMatch(/<script[^>]+src="https?:/);
  });

  it("builds an Explainer Video marker document with a vendored style", () => {
    const built = buildSceneHtml("explainer.video", base);
    expect(built.engine).toBe("explainer.video");
    expect(built.html).toContain('"styleId"');
    expect(built.html).toContain('name="imagineer-engine" content="explainer-video"');
    expect(built.details).toMatchObject({ engine: "explainer.video", aspect: "16:9" });

    const portrait = buildSceneHtml(
      "explainer.video",
      { ...base, width: 1080, height: 1920 },
      { styleId: "kurzgesagt-cosmos" },
    );
    expect(portrait.details).toMatchObject({
      styleId: "kurzgesagt-cosmos",
      aspect: "9:16",
      styleTitle: expect.any(String),
    });
    expect(() => buildSceneHtml("explainer.video", base, { styleId: "not-a-real-style" })).toThrow(
      /Unknown Explainer Video style/,
    );
  });

  it("rejects an unknown engine", () => {
    // @ts-expect-error deliberate invalid input
    expect(() => buildSceneHtml("not-an-engine", base)).toThrow(/Unknown Wave 1 scene engine/);
  });
});
