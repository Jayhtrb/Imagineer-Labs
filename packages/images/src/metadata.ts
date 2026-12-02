/**
 * Lossless metadata stripping for uploaded images.
 *
 * Removes everything that can carry private or identifying data — EXIF (GPS
 * position, camera serials, timestamps, thumbnails), XMP, IPTC/Photoshop
 * blocks, comments, text chunks, C2PA/JUMBF manifests and any bytes after the
 * image ends (which also defeats appended polyglot payloads) — without
 * touching pixel data.
 *
 * Visual correctness is preserved:
 * - **Orientation** is kept: if the original EXIF has an Orientation tag, it is
 *   rewritten as a minimal EXIF block containing only that tag, so every
 *   viewer that rotated the original rotates the stripped file the same way.
 * - **Colour** is kept: ICC profiles (JPEG APP2, PNG iCCP, WebP ICCP), sRGB,
 *   gamma and chromaticity chunks, Adobe APP14 (colour transform) and pixel
 *   density are left in place.
 * - Malformed EXIF is rejected rather than guessed at, so an unreadable
 *   orientation is never silently dropped.
 */
import type { ImageFormat } from "./types";

export class MetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetadataError";
  }
}

export interface StripResult {
  bytes: Uint8Array;
  /** EXIF orientation preserved (1–8), or null if the image had none. */
  orientation: number | null;
  /** What was removed, for logs/provenance (e.g. "jpeg:APP1/Exif"). */
  removed: string[];
}

const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
const u16be = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const u32be = (b: Uint8Array, o: number) =>
  ((b[o]! << 24) >>> 0) + (b[o + 1]! << 16) + (b[o + 2]! << 8) + b[o + 3]!;
const u32le = (b: Uint8Array, o: number) =>
  (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ─── EXIF orientation ────────────────────────────────────────────────────────

/**
 * Reads the Orientation tag (0x0112) from a TIFF/EXIF block. Accepts an
 * optional "Exif\0\0" prefix. Returns null when there is no orientation; throws
 * MetadataError when the block is malformed.
 */
export function readExifOrientation(block: Uint8Array): number | null {
  let tiff = block;
  if (tiff.length >= 6 && ascii(tiff, 0, 6) === "Exif\0\0") tiff = tiff.subarray(6);
  if (tiff.length < 8) throw new MetadataError("The image's EXIF data is malformed.");
  const order = ascii(tiff, 0, 2);
  if (order !== "II" && order !== "MM")
    throw new MetadataError("The image's EXIF data is malformed.");
  const le = order === "II";
  const r16 = (o: number) => {
    if (o + 2 > tiff.length) throw new MetadataError("The image's EXIF data is malformed.");
    return le ? tiff[o]! | (tiff[o + 1]! << 8) : u16be(tiff, o);
  };
  const r32 = (o: number) => {
    if (o + 4 > tiff.length) throw new MetadataError("The image's EXIF data is malformed.");
    return le ? u32le(tiff, o) : u32be(tiff, o);
  };
  if (r16(2) !== 42) throw new MetadataError("The image's EXIF data is malformed.");
  const ifd = r32(4);
  const count = r16(ifd);
  if (count > 1000) throw new MetadataError("The image's EXIF data is malformed.");
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (r16(entry) !== 0x0112) continue;
    const type = r16(entry + 2);
    const value = type === 3 ? r16(entry + 8) : type === 4 ? r32(entry + 8) : -1;
    if (value < 1 || value > 8) throw new MetadataError("The image's EXIF orientation is invalid.");
    return value;
  }
  return null;
}

/** A minimal big-endian TIFF block holding only the Orientation tag. */
export function orientationOnlyTiff(orientation: number): Uint8Array {
  return new Uint8Array([
    0x4d,
    0x4d,
    0x00,
    0x2a,
    0x00,
    0x00,
    0x00,
    0x08, // "MM", 42, IFD0 at 8
    0x00,
    0x01, // one entry
    0x01,
    0x12,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    orientation,
    0x00,
    0x00, // Orientation SHORT
    0x00,
    0x00,
    0x00,
    0x00, // no next IFD
  ]);
}

// ─── JPEG ────────────────────────────────────────────────────────────────────

function stripJpeg(b: Uint8Array): StripResult {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  const removed: string[] = [];
  let orientation: number | null = null;
  let exifWritten = false;
  let o = 2;
  const segment = (start: number, length: number) => b.subarray(start, start + 2 + length);

  while (o < b.length) {
    if (b[o] !== 0xff) throw new MetadataError("The JPEG structure is damaged.");
    const marker = b[o + 1]!;
    if (marker === 0xff) {
      o++;
      continue;
    }
    if (marker === 0xd9) {
      out.push(b.subarray(o, o + 2));
      if (o + 2 < b.length) removed.push(`jpeg:trailing-data(${b.length - o - 2} bytes)`);
      return { bytes: concat(out), orientation, removed };
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      out.push(b.subarray(o, o + 2));
      o += 2;
      continue;
    }
    if (o + 4 > b.length) throw new MetadataError("The JPEG structure is damaged.");
    const length = u16be(b, o + 2);
    if (length < 2 || o + 2 + length > b.length)
      throw new MetadataError("The JPEG structure is damaged.");
    const payload = b.subarray(o + 4, o + 2 + length);
    const id = ascii(payload, 0, Math.min(payload.length, 30));

    if (marker === 0xda) {
      // Start of scan: copy the header, then entropy-coded data up to the next marker.
      out.push(segment(o, length));
      let p = o + 2 + length;
      while (
        p < b.length - 1 &&
        !(b[p] === 0xff && b[p + 1] !== 0x00 && !(b[p + 1]! >= 0xd0 && b[p + 1]! <= 0xd7))
      )
        p++;
      out.push(b.subarray(o + 2 + length, p));
      o = p;
      continue;
    }

    let keep = true;
    let label = "";
    if (marker === 0xe1) {
      keep = false;
      if (id.startsWith("Exif\0\0")) {
        label = "APP1/Exif";
        const value = readExifOrientation(payload);
        if (value !== null && !exifWritten) {
          orientation = value;
          const exif = concat([new TextEncoder().encode("Exif\0\0"), orientationOnlyTiff(value)]);
          const len = exif.length + 2;
          out.push(new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff]), exif);
          exifWritten = true;
        }
      } else label = id.startsWith("http://ns.adobe.com/") ? "APP1/XMP" : "APP1";
    } else if (marker === 0xe2) {
      // ICC profiles affect colour; MPF (multi-picture offsets) is dropped with the trailing images.
      keep = id.startsWith("ICC_PROFILE\0");
      label = keep ? "" : id.startsWith("MPF\0") ? "APP2/MPF" : "APP2";
    } else if (marker === 0xe0 || marker === 0xee) {
      keep = true; // JFIF/JFXX, Adobe colour transform
    } else if (marker >= 0xe3 && marker <= 0xef) {
      keep = false;
      label =
        marker === 0xed ? "APP13/IPTC" : marker === 0xeb ? "APP11/JUMBF" : `APP${marker - 0xe0}`;
    } else if (marker === 0xfe) {
      keep = false;
      label = "COM";
    }
    if (keep) out.push(segment(o, length));
    else removed.push(`jpeg:${label}`);
    o += 2 + length;
  }
  throw new MetadataError("The JPEG has no end marker.");
}

// ─── PNG ─────────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of bytes) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const body = concat([new TextEncoder().encode(type), data]);
  const crc = crc32(body);
  return concat([
    new Uint8Array([
      data.length >>> 24,
      (data.length >> 16) & 0xff,
      (data.length >> 8) & 0xff,
      data.length & 0xff,
    ]),
    body,
    new Uint8Array([crc >>> 24, (crc >> 16) & 0xff, (crc >> 8) & 0xff, crc & 0xff]),
  ]);
}

const PNG_DROP = new Set(["tEXt", "zTXt", "iTXt", "tIME", "caBX", "dSIG"]);

function stripPng(b: Uint8Array): StripResult {
  const out: Uint8Array[] = [b.subarray(0, 8)];
  const removed: string[] = [];
  let orientation: number | null = null;
  let o = 8;
  while (o + 12 <= b.length) {
    const length = u32be(b, o);
    const type = ascii(b, o + 4, 4);
    const end = o + 12 + length;
    if (end > b.length) throw new MetadataError("The PNG structure is damaged.");
    const data = b.subarray(o + 8, o + 8 + length);
    if (type === "eXIf") {
      const value = readExifOrientation(data);
      removed.push("png:eXIf");
      if (value !== null) {
        orientation = value;
        out.push(pngChunk("eXIf", orientationOnlyTiff(value)));
      }
    } else if (PNG_DROP.has(type)) {
      removed.push(`png:${type}`);
    } else {
      out.push(b.subarray(o, end));
    }
    o = end;
    if (type === "IEND") {
      if (o < b.length) removed.push(`png:trailing-data(${b.length - o} bytes)`);
      return { bytes: concat(out), orientation, removed };
    }
  }
  throw new MetadataError("The PNG has no end chunk.");
}

// ─── WebP ────────────────────────────────────────────────────────────────────

const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);

function stripWebp(b: Uint8Array): StripResult {
  const riffSize = u32le(b, 4);
  const end = Math.min(b.length, 8 + riffSize);
  const chunks: Uint8Array[] = [];
  const removed: string[] = [];
  let orientation: number | null = null;
  let vp8xIndex = -1;
  let o = 12;
  while (o + 8 <= end) {
    const type = ascii(b, o, 4);
    const size = u32le(b, o + 4);
    const next = o + 8 + size + (size & 1);
    if (o + 8 + size > end) throw new MetadataError("The WebP structure is damaged.");
    if (type === "EXIF") {
      const value = readExifOrientation(b.subarray(o + 8, o + 8 + size));
      removed.push("webp:EXIF");
      if (value !== null) {
        orientation = value;
        const tiff = orientationOnlyTiff(value);
        chunks.push(
          concat([new TextEncoder().encode("EXIF"), new Uint8Array([tiff.length, 0, 0, 0]), tiff]),
        );
      }
    } else if (WEBP_KEEP.has(type)) {
      if (type === "VP8X") vp8xIndex = chunks.length;
      chunks.push(b.subarray(o, Math.min(next, end)));
    } else {
      removed.push(`webp:${type.trim() || "unknown"}`);
    }
    o = next;
  }
  if (end < b.length) removed.push(`webp:trailing-data(${b.length - end} bytes)`);
  if (vp8xIndex >= 0) {
    // Update the VP8X flags: EXIF (0x08) only if we kept orientation, XMP (0x04) never.
    const vp8x = new Uint8Array(chunks[vp8xIndex]!);
    vp8x[8] = (vp8x[8]! & ~0x0c) | (orientation !== null ? 0x08 : 0);
    chunks[vp8xIndex] = vp8x;
  }
  const body = concat(chunks);
  const size = body.length + 4;
  return {
    bytes: concat([
      new TextEncoder().encode("RIFF"),
      new Uint8Array([size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff]),
      new TextEncoder().encode("WEBP"),
      body,
    ]),
    orientation,
    removed,
  };
}

/**
 * Strips private metadata from a validated PNG, JPEG or WebP. Run it after
 * `validateImageBytes`, then validate and hash the *result* — that is what
 * gets stored.
 */
export function stripImageMetadata(bytes: Uint8Array, format: ImageFormat): StripResult {
  if (format === "jpeg") return stripJpeg(bytes);
  if (format === "png") return stripPng(bytes);
  return stripWebp(bytes);
}
