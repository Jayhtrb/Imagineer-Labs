import { synthesizeWav, type Asset, type Composition } from "@imagineer/video-core";

/** Loads a stored voice generation's WAV bytes. Implementations must enforce tenant isolation. */
export type VoiceAssetResolver = (
  asset: Extract<Asset, { kind: "voice" }>,
) => Promise<Buffer | Uint8Array>;

export interface AssetPolicy {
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
