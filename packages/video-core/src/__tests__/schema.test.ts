import { describe, expect, it } from "vitest";
import { createBlankComposition, createDemoComposition } from "../demo";
import { LIMITS } from "../limits";
import {
  assertComposition,
  isImageAsset,
  parseComposition,
  withResolvedImageSources,
} from "../schema";
import { threeScenes } from "./fixtures";

describe("composition schema", () => {
  it("applies defaults", () => {
    const c = assertComposition(threeScenes());
    expect(c.background).toBe("#0b0c0f");
    expect(c.audio).toEqual([]);
    expect(c.subtitleStyle.burnIn).toBe(true);
  });

  it("accepts the demo and blank templates at several resolutions", () => {
    for (const opts of [
      {},
      { width: 1920, height: 1080, fps: 60 },
      { width: 1080, height: 1920, fps: 24 },
    ]) {
      expect(parseComposition(createDemoComposition(opts)).success).toBe(true);
    }
    expect(parseComposition(createBlankComposition()).success).toBe(true);
  });

  it.each([
    ["odd dimensions", { width: 641 }, "even"],
    ["too wide", { width: 4000 }, "width"],
    ["fps too high", { fps: 120 }, "fps"],
    ["wrong version", { schemaVersion: 2 }, "schemaVersion"],
  ])("rejects %s", (_name, patch, expected) => {
    const result = parseComposition({ ...threeScenes(), ...patch });
    expect(result.success).toBe(false);
    if (!result.success) expect(JSON.stringify(result.errors)).toContain(expected);
  });

  it("rejects transitions longer than adjacent scenes", () => {
    const input = threeScenes();
    input.scenes[2]!.transitionIn = { type: "fade", durationInFrames: 25 };
    const result = parseComposition(input);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.errors[0]?.message).toMatch(/longer than an adjacent scene/);
  });

  it("checks references and ids", () => {
    const input = threeScenes({
      audio: [{ id: "m", assetId: "missing" }],
      subtitles: [{ startFrame: 10, endFrame: 5, text: "x" }],
    });
    input.scenes[0]!.layers = [
      { id: "dup", type: "text", text: "a" },
      { id: "dup", type: "image", assetId: "nope", width: 10, height: 10 },
    ];
    const result = parseComposition(input);
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.errors.map((e) => e.message).join(" | ");
      expect(messages).toContain("Duplicate layer id");
      expect(messages).toContain('Unknown asset "nope"');
      expect(messages).toContain("Unknown audio asset");
      expect(messages).toContain("end after it starts");
    }
  });

  it("refuses executable or remote-but-insecure assets", () => {
    for (const src of ["javascript:alert(1)", "http://example.com/a.png", "file:///etc/passwd"]) {
      const input = threeScenes({ assets: { img: { kind: "image", src } } });
      expect(parseComposition(input).success).toBe(false);
    }
    const ok = threeScenes({
      assets: { img: { kind: "image", src: "https://cdn.example.com/a.png" } },
    });
    expect(parseComposition(ok).success).toBe(true);
  });

  it("enforces the total duration limit", () => {
    const input = threeScenes();
    input.scenes = Array.from({ length: 2 }, (_, i) => ({
      id: `s${i}`,
      durationInFrames: LIMITS.maxDurationInFrames,
      layers: [],
    }));
    const result = parseComposition(input);
    expect(result.success).toBe(false);
  });
});

describe("library images", () => {
  const SHA = "a".repeat(64);
  const lib = {
    kind: "library_image" as const,
    libraryAssetId: "0f0e0d0c-0b0a-4908-8706-050403020100",
    sha256: SHA,
    width: 1536,
    height: 864,
  };

  it("lets image layers reference library assets by id and hash (no URL, no bytes)", () => {
    const base = threeScenes();
    const c = assertComposition({
      ...base,
      assets: { hero: lib },
      scenes: base.scenes!.map((s, i) =>
        i === 0
          ? {
              ...s,
              layers: [{ id: "img", type: "image", assetId: "hero", width: 100, height: 50 }],
            }
          : s,
      ),
    });
    expect(c.assets.hero).toEqual(lib);
    expect(isImageAsset(c.assets.hero)).toBe(true);
  });

  it("rejects malformed references and library images used as audio", () => {
    const base = threeScenes();
    expect(
      parseComposition({ ...base, assets: { hero: { ...lib, sha256: "nope" } } }).success,
    ).toBe(false);
    expect(
      parseComposition({ ...base, assets: { hero: { ...lib, libraryAssetId: "../x" } } }).success,
    ).toBe(false);
    const asAudio = parseComposition({
      ...base,
      assets: { hero: lib },
      audio: [{ id: "a", assetId: "hero" }],
    });
    expect(asAudio.success).toBe(false);
  });

  it("swaps in preview URLs without touching the spec", () => {
    const base = threeScenes();
    const c = assertComposition({ ...base, assets: { hero: lib } });
    const preview = withResolvedImageSources(c, { hero: "https://storage.test/signed" });
    expect(preview.assets.hero).toEqual({ kind: "image", src: "https://storage.test/signed" });
    expect(c.assets.hero).toEqual(lib);
    expect(withResolvedImageSources(c, {})).toBe(c);
  });
});
