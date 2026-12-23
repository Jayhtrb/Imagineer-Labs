import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { explainerVideoRoot, parseExplainerSpec } from "./explainer";

describe("Explainer Video scene marker", () => {
  it("parses the marker document queued by the web app", () => {
    const html =
      '<!doctype html><html><head><script id="imagineer-explainer-spec" type="application/json">{"styleId":"vox-halftone","aspect":"9:16","durationSeconds":12}</script></head><body></body></html>';
    expect(parseExplainerSpec(html)).toEqual({
      styleId: "vox-halftone",
      aspect: "9:16",
      durationSeconds: 12,
    });
  });

  it("ignores normal browser scenes and invalid style ids", () => {
    expect(parseExplainerSpec("<html><body>plain scene</body></html>")).toBeNull();
    expect(
      parseExplainerSpec(
        '<script id="imagineer-explainer-spec" type="application/json">{"styleId":"../etc","aspect":"16:9"}</script>',
      ),
    ).toBeNull();
  });

  it("finds the vendored Explainer Video runtime and styles", () => {
    const root = explainerVideoRoot();
    expect(existsSync(join(root, "core", "runtime", "stage.js"))).toBe(true);
    expect(existsSync(join(root, "styles", "vox-halftone", "demo", "index.html"))).toBe(true);
    expect(existsSync(join(root, "node_modules", "three", "build", "three.module.js"))).toBe(true);
  });
});
