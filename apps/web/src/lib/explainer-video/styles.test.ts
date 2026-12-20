import { describe, expect, it } from "vitest";
import {
  buildExplainerPreviewHtml,
  buildExplainerSceneHtml,
  explainerAspectFor,
  explainerStyleStations,
  getExplainerStyle,
  isExplainerStyleId,
  listExplainerStyles,
} from "./styles";

describe("Explainer Video styles loader", () => {
  it("loads all 132 vendored styles across 8 categories", () => {
    const styles = listExplainerStyles();
    expect(styles).toHaveLength(132);
    expect(explainerStyleStations(styles)).toHaveLength(8);
    expect(styles.every((style) => style.durationSeconds > 0 && style.fps >= 1)).toBe(true);
    expect(explainerAspectFor(1080, 1920)).toBe("9:16");
    expect(explainerAspectFor(1920, 1080)).toBe("16:9");
  });

  it("rejects unsafe or unknown style ids", () => {
    expect(isExplainerStyleId("vox-halftone")).toBe(true);
    expect(isExplainerStyleId("../vox-halftone")).toBe(false);
    expect(getExplainerStyle("not-a-style")).toBeNull();
    expect(buildExplainerPreviewHtml("../etc")).toBeNull();
    expect(() => buildExplainerSceneHtml({ styleId: "not-a-style", aspect: "16:9" })).toThrow();
  });

  it("builds a marker document and rewrites preview imports to the sandbox proxy", () => {
    const built = buildExplainerSceneHtml({
      styleId: "vox-halftone",
      aspect: "9:16",
      durationSeconds: 8,
    });
    expect(built.html).toContain("imagineer-explainer-spec");
    expect(built.html).toContain('"styleId":"vox-halftone"');
    expect(built.details).toMatchObject({ styleId: "vox-halftone", aspect: "9:16" });

    const preview = buildExplainerPreviewHtml("vox-halftone");
    expect(preview).toBeTruthy();
    expect(preview).toContain("/sandbox/explainer-video/files/core/runtime/stage.js");
    expect(preview).toContain(
      "/sandbox/explainer-video/files/node_modules/three/build/three.module.js",
    );
    expect(preview).not.toContain('"/core/runtime/');
  });
});
