import { assertComposition } from "@imagineer/video-core";
import { describe, expect, it } from "vitest";
import {
  libraryAssetKey,
  placeLibraryImage,
  referencedLibraryAssets,
  removeSceneImage,
  SCENE_IMAGE_LAYER_ID,
  SCENE_SCRIM_LAYER_ID,
  sceneLibraryImage,
} from "./placement";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const img = (id: string, c = "a") => ({
  libraryAssetId: id,
  sha256: c.repeat(64),
  width: 1536,
  height: 864,
  label: "A misty harbour",
});

const base = () =>
  assertComposition({
    schemaVersion: 1,
    name: "Film",
    width: 1280,
    height: 720,
    fps: 30,
    scenes: [
      {
        id: "intro",
        durationInFrames: 60,
        layers: [{ id: "title", type: "text", text: "Hello", x: 640, y: 360 }],
      },
      { id: "outro", durationInFrames: 60, layers: [] },
    ],
  });

describe("scene image placement", () => {
  it("adds a full-frame image under existing layers, plus a legibility scrim", () => {
    const c = placeLibraryImage(base(), "intro", img(A));
    const layers = c.scenes[0]!.layers;
    expect(layers.map((l) => l.id)).toEqual([SCENE_IMAGE_LAYER_ID, SCENE_SCRIM_LAYER_ID, "title"]);
    expect(layers[0]).toMatchObject({ type: "image", width: 1280, height: 720, fit: "cover" });
    const ref = sceneLibraryImage(c, "intro")!;
    expect(ref.asset).toEqual({ kind: "library_image", ...img(A) });
    // Only an id and a hash are stored — never a URL or bytes.
    expect(JSON.stringify(c)).not.toMatch(/https?:|data:/);
    expect(c.scenes[1]!.layers).toEqual([]);
  });

  it("replacing swaps only the image and drops the unused previous asset", () => {
    const first = placeLibraryImage(base(), "intro", img(A));
    const moved = {
      ...first,
      scenes: first.scenes.map((s) => ({
        ...s,
        layers: s.layers.map((l) => (l.id === SCENE_IMAGE_LAYER_ID ? { ...l, opacity: 0.8 } : l)),
      })),
    };
    const next = placeLibraryImage(moved, "intro", img(B, "b"));
    expect(sceneLibraryImage(next, "intro")!.asset.libraryAssetId).toBe(B);
    expect(next.scenes[0]!.layers.find((l) => l.id === SCENE_IMAGE_LAYER_ID)).toMatchObject({
      opacity: 0.8,
    });
    expect(referencedLibraryAssets(next)).toEqual([B]);
  });

  it("reuses one asset entry when the same image is used in two scenes", () => {
    const c = placeLibraryImage(placeLibraryImage(base(), "intro", img(A)), "outro", img(A));
    expect(Object.keys(c.assets)).toEqual([libraryAssetKey(c, A)]);
    expect(sceneLibraryImage(c, "outro")!.key).toBe(sceneLibraryImage(c, "intro")!.key);
  });

  it("removes the image and scrim; unknown scenes are refused", () => {
    const c = removeSceneImage(placeLibraryImage(base(), "intro", img(A)), "intro");
    expect(c.scenes[0]!.layers.map((l) => l.id)).toEqual(["title"]);
    expect(c.assets).toEqual({});
    expect(() => placeLibraryImage(base(), "nope", img(A))).toThrow(/isn't in this composition/);
  });
});
