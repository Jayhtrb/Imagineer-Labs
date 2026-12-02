import { createHash } from "node:crypto";
import { synthesizeWav, type Asset, type Composition } from "@imagineer/video-core";

/** Loads a stored voice generation's WAV bytes. Implementations must enforce tenant isolation. */
export type VoiceAssetResolver = (
  asset: Extract<Asset, { kind: "voice" }>,
) => Promise<Buffer | Uint8Array>;

/**
 * Loads a workspace library image's bytes. Implementations must enforce tenant
 * isolation and the asset's ready/approved state; the renderer re-checks the
 * SHA-256 and the real format of whatever is returned.
 */
export type LibraryImageResolver = (
  asset: Extract<Asset, { kind: "library_image" }>,
) => Promise<Buffer | Uint8Array>;

export interface AssetPolicy {
  /** Required to render compositions that contain `library_image` assets. */
  resolveLibraryImage?: LibraryImageResolver;
  /** Required to render compositions that contain `voice` assets. */
  resolveVoiceAsset?: VoiceAssetResolver;
  /** Hostnames allowed for https:// assets. Empty = remote assets disabled. */
  allowedHosts?: string[];
  maxBytes?: number;
  fetch?: typeof fetch;
}

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

export class AssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssetError";
  }
}

function decodeDataUri(uri: string): { mime: string; bytes: Buffer } {
  const match = /^data:([^;,]+)((?:;[^;,]+)*?),(.*)$/s.exec(uri);
  if (!match) throw new AssetError("Malformed data URI.");
  const [, mime, params, payload] = match;
  const isBase64 = (params ?? "").split(";").includes("base64");
  return {
    mime: mime!,
    bytes: isBase64
      ? Buffer.from(payload!, "base64")
      : Buffer.from(decodeURIComponent(payload!), "utf8"),
  };
}

async function fetchRemote(
  src: string,
  policy: AssetPolicy,
): Promise<{ mime: string; bytes: Buffer }> {
  const url = new URL(src);
  if (url.protocol !== "https:" || !(policy.allowedHosts ?? []).includes(url.hostname)) {
    throw new AssetError(`Remote asset host "${url.hostname}" is not allowed.`);
  }
  const response = await (policy.fetch ?? fetch)(url, {
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new AssetError(`Asset download failed (HTTP ${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > (policy.maxBytes ?? DEFAULT_MAX_BYTES))
    throw new AssetError("Asset is too large.");
  return {
    mime: response.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream",
    bytes,
  };
}

async function loadBytes(src: string, policy: AssetPolicy) {
  const loaded = src.startsWith("data:") ? decodeDataUri(src) : await fetchRemote(src, policy);
  if (loaded.bytes.length > (policy.maxBytes ?? DEFAULT_MAX_BYTES))
    throw new AssetError("Asset is too large.");
  return loaded;
}

/** Real image type from magic bytes (PNG, JPEG, WebP) — never the stored label. */
export function sniffImageMime(
  bytes: Uint8Array,
): "image/png" | "image/jpeg" | "image/webp" | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  )
    return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  )
    return "image/webp";
  return null;
}

async function loadLibraryImage(
  id: string,
  asset: Extract<Asset, { kind: "library_image" }>,
  policy: AssetPolicy,
): Promise<string> {
  if (!policy.resolveLibraryImage)
    throw new AssetError(
      `Image "${id}" comes from the asset library, but no library resolver is configured.`,
    );
  const bytes = Buffer.from(await policy.resolveLibraryImage(asset));
  if (bytes.length > (policy.maxBytes ?? DEFAULT_MAX_BYTES))
    throw new AssetError(`Library image "${id}" is too large.`);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== asset.sha256)
    throw new AssetError(
      `Library image "${id}" failed its integrity check (stored bytes don't match the composition's SHA-256).`,
    );
  const mime = sniffImageMime(bytes);
  if (!mime) throw new AssetError(`Library image "${id}" is not a PNG, JPEG or WebP file.`);
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

/**
 * Returns a copy of the composition whose image assets are all data URIs, so
 * the SVG rasterizer never performs network access while drawing frames.
 */
export async function inlineImageAssets(
  c: Composition,
  policy: AssetPolicy = {},
): Promise<Composition> {
  const assets: Record<string, Asset> = {};
  for (const [id, asset] of Object.entries(c.assets)) {
    if (asset.kind === "image" && asset.src.startsWith("data:")) {
      // Enforce the size limit on inline images too.
      await loadBytes(asset.src, policy);
      assets[id] = asset;
    } else if (asset.kind === "library_image") {
      assets[id] = { kind: "image", src: await loadLibraryImage(id, asset, policy) };
    } else if (asset.kind === "image") {
      const { mime, bytes } = await loadBytes(asset.src, policy);
      if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(mime))
        throw new AssetError(`Unsupported image type "${mime}".`);
      assets[id] = { kind: "image", src: `data:${mime};base64,${bytes.toString("base64")}` };
    } else {
      assets[id] = asset;
    }
  }
  return { ...c, assets };
}

/** Audio bytes for an audio track's asset (synthesized or decoded). */
export async function loadAudioAsset(asset: Asset, policy: AssetPolicy = {}): Promise<Buffer> {
  if (asset.kind === "synth") return Buffer.from(synthesizeWav(asset));
  if (asset.kind === "audio") return (await loadBytes(asset.src, policy)).bytes;
  if (asset.kind === "voice") {
    if (!policy.resolveVoiceAsset) {
      throw new AssetError(
        "This composition uses generated voice audio, but no voice resolver is configured.",
      );
    }
    const bytes = Buffer.from(await policy.resolveVoiceAsset(asset));
    if (bytes.length > (policy.maxBytes ?? DEFAULT_MAX_BYTES))
      throw new AssetError("Asset is too large.");
    return bytes;
  }
  throw new AssetError("Image assets cannot be used as audio.");
}
