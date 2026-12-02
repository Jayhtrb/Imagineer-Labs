import {
  assertComposition,
  layerSchema,
  type Asset,
  type Composition,
  type LibraryImageAsset,
} from "@imagineer/video-core";

/**
 * Pure composition edits for scene images from the asset library. The spec
 * stores only the library asset id and its SHA-256 (never a URL or bytes);
 * callers save the result as a new revision, so the previous one is kept as a
 * checkpoint and can be restored.
 */

/** Layer ids the Visual Asset Studio owns inside a scene. */
export const SCENE_IMAGE_LAYER_ID = "studio-image";
export const SCENE_SCRIM_LAYER_ID = "studio-scrim";

export interface LibraryImageRef {
  libraryAssetId: string;
  sha256: string;
  width: number;
  height: number;
  label?: string;
}

/** Composition asset key for a library asset (stable, and unique per asset). */
export function libraryAssetKey(c: Composition, libraryAssetId: string): string {
  for (const [key, asset] of Object.entries(c.assets))
    if (asset.kind === "library_image" && asset.libraryAssetId === libraryAssetId) return key;
  const compact = libraryAssetId.replace(/-/g, "");
  for (const length of [8, 16, 32]) {
    const key = `lib-${compact.slice(0, length)}`;
    if (!c.assets[key]) return key;
  }
  throw new Error("Could not allocate an asset key.");
}

/** Drops library image assets no layer uses any more (the old revision keeps them). */
function pruneLibraryAssets(c: Composition): Composition {
  const used = new Set(
    c.scenes.flatMap((s) => s.layers.flatMap((l) => (l.type === "image" ? [l.assetId] : []))),
  );
  const assets: Record<string, Asset> = {};
  for (const [key, asset] of Object.entries(c.assets))
    if (asset.kind !== "library_image" || used.has(key)) assets[key] = asset;
  return { ...c, assets };
}

/** The library image a scene currently shows through the studio layer, if any. */
export function sceneLibraryImage(
  c: Composition,
  sceneId: string,
): { key: string; asset: LibraryImageAsset } | null {
  const layer = c.scenes
    .find((s) => s.id === sceneId)
    ?.layers.find((l) => l.id === SCENE_IMAGE_LAYER_ID && l.type === "image");
  if (!layer || layer.type !== "image") return null;
  const asset = c.assets[layer.assetId];
  return asset?.kind === "library_image" ? { key: layer.assetId, asset } : null;
}

/**
 * Sets a scene's image: a full-frame `cover` layer beneath everything else,
 * plus a soft scrim so existing text stays legible. Replacing keeps the layer
 * (and any timing/animation the user gave it) and swaps only the image.
 */
export function placeLibraryImage(
  c: Composition,
  sceneId: string,
  image: LibraryImageRef,
): Composition {
  const scene = c.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new Error(`Scene "${sceneId}" isn't in this composition.`);
  const key = libraryAssetKey(c, image.libraryAssetId);
  const asset: LibraryImageAsset = {
    kind: "library_image",
    libraryAssetId: image.libraryAssetId,
    sha256: image.sha256,
    width: image.width,
    height: image.height,
    ...(image.label ? { label: image.label.slice(0, 200) } : {}),
  };
  const existing = scene.layers.find((l) => l.id === SCENE_IMAGE_LAYER_ID);
  let layers = scene.layers;
  if (existing?.type === "image") {
    layers = layers.map((l) => (l.id === SCENE_IMAGE_LAYER_ID ? { ...l, assetId: key } : l));
  } else {
    if (existing)
      throw new Error(`Scene "${sceneId}" has a layer named "${SCENE_IMAGE_LAYER_ID}".`);
    const imageLayer = layerSchema.parse({
      id: SCENE_IMAGE_LAYER_ID,
      name: "Scene image",
      type: "image",
      assetId: key,
      x: c.width / 2,
      y: c.height / 2,
      width: c.width,
      height: c.height,
      fit: "cover",
    });
    const scrim = scene.layers.some((l) => l.id === SCENE_SCRIM_LAYER_ID)
      ? []
      : [
          layerSchema.parse({
            id: SCENE_SCRIM_LAYER_ID,
            name: "Image scrim",
            type: "shape",
            shape: "rect",
            x: c.width / 2,
            y: c.height / 2,
            width: c.width,
            height: c.height,
            fill: "#0b0b10",
            opacity: 0.35,
          }),
        ];
    layers = [imageLayer, ...scrim, ...layers];
  }
  const next: Composition = {
    ...c,
    assets: { ...c.assets, [key]: asset },
    scenes: c.scenes.map((s) => (s.id === sceneId ? { ...s, layers } : s)),
  };
  return assertComposition(pruneLibraryAssets(next));
}

/** Removes the studio image (and its scrim) from a scene. */
export function removeSceneImage(c: Composition, sceneId: string): Composition {
  if (!c.scenes.some((s) => s.id === sceneId))
    throw new Error(`Scene "${sceneId}" isn't in this composition.`);
  const next: Composition = {
    ...c,
    scenes: c.scenes.map((s) =>
      s.id === sceneId
        ? {
            ...s,
            layers: s.layers.filter(
              (l) => l.id !== SCENE_IMAGE_LAYER_ID && l.id !== SCENE_SCRIM_LAYER_ID,
            ),
          }
        : s,
    ),
  };
  return assertComposition(pruneLibraryAssets(next));
}

/** Library asset ids referenced anywhere in a composition. */
export function referencedLibraryAssets(c: Composition): string[] {
  return [
    ...new Set(
      Object.values(c.assets).flatMap((a) =>
        a.kind === "library_image" ? [a.libraryAssetId] : [],
      ),
    ),
  ];
}
