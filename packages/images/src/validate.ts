/**
 * Validation for untrusted image bytes — provider responses and user uploads
 * alike. The declared MIME type and file name are never trusted: the format
 * comes from the file's magic bytes, dimensions from its own header, and the
 * declared type must agree with what the bytes actually are.
 *
 * Only PNG, JPEG and WebP are accepted. SVG (scriptable), GIF, HEIC, TIFF,
 * PDF and everything else are rejected.
 */
import { IMAGE_MIME_TYPES, type ImageFormat } from "./types";

export const IMAGE_LIMITS = {
  /** Matches the `assets` storage bucket's file size limit. */
  maxBytes: 20 * 1024 * 1024,
  minDimension: 16,
  maxDimension: 8192,
  /** Guards against decompression bombs (tiny file, huge canvas). */
  maxPixels: 40_000_000,
} as const;

export type ImageLimits = Partial<Record<keyof typeof IMAGE_LIMITS, number>>;

export interface ImageFileInfo {
  format: ImageFormat;
  mimeType: string;
  width: number;
  height: number;
  byteSize: number;
  /** Hex SHA-256 of the exact bytes (provenance and de-duplication). */
  sha256: string;
}

export type ImageValidationCode =
  "empty" | "too_large" | "unsupported_format" | "mime_mismatch" | "corrupt" | "dimensions";

export type ImageValidationResult =
  { ok: true; info: ImageFileInfo } | { ok: false; code: ImageValidationCode; message: string };

const u16be = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const u32be = (b: Uint8Array, o: number) =>
  ((b[o]! << 24) >>> 0) + (b[o + 1]! << 16) + (b[o + 2]! << 8) + b[o + 3]!;
const u24le = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16);
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Identifies the format by magic bytes only. */
export function sniffFormat(bytes: Uint8Array): ImageFormat | "svg" | "gif" | null {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((v, i) => bytes[i] === v)) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "jpeg";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP")
    return "webp";
  if (bytes.length >= 6 && /^GIF8[79]a/.test(ascii(bytes, 0, 6))) return "gif";
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "svg";
  return null;
}

type Dims = { width: number; height: number } | null;

function pngDimensions(b: Uint8Array): Dims {
  // IHDR must be the first chunk; the file must end with IEND (nothing appended).
  if (b.length < 8 + 25 + 12 || ascii(b, 12, 4) !== "IHDR" || u32be(b, 8) !== 13) return null;
  if (ascii(b, b.length - 8, 4) !== "IEND") return null;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

function jpegDimensions(b: Uint8Array): Dims {
  // Must end with EOI; only zero padding may follow it (no appended payloads).
  let end = b.length;
  while (end > 2 && b[end - 1] === 0x00) end--;
  if (b[end - 2] !== 0xff || b[end - 1] !== 0xd9) return null;
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) return null;
    const marker = b[o + 1]!;
    if (marker === 0xff) {
      o++;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      o += 2;
      continue;
    }
    const length = u16be(b, o + 2);
    if (length < 2) return null;
    // SOF0–SOF15, excluding DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: u16be(b, o + 5), width: u16be(b, o + 7) };
    }
    if (marker === 0xda) return null; // reached scan data without a frame header
    o += 2 + length;
  }
  return null;
}

function webpDimensions(b: Uint8Array): Dims {
  const riffSize = b[4]! | (b[5]! << 8) | (b[6]! << 16) | (b[7]! << 24);
  // The RIFF size must cover the file exactly (nothing appended, nothing missing).
  if (riffSize + 8 !== b.length || b.length < 30) return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8 ") {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { width: (b[26]! | (b[27]! << 8)) & 0x3fff, height: (b[28]! | (b[29]! << 8)) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (b[20] !== 0x2f) return null;
    const width = 1 + (((b[22]! & 0x3f) << 8) | b[21]!);
    const height = 1 + (((b[24]! & 0x0f) << 10) | (b[23]! << 2) | ((b[22]! & 0xc0) >> 6));
    return { width, height };
  }
  if (chunk === "VP8X") return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
  return null;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Normalizes a declared MIME type ("image/jpg; charset=…" → "image/jpeg"). */
function normalizeMime(mime: string | null | undefined): string | null {
  if (!mime) return null;
  const base = mime.split(";")[0]!.trim().toLowerCase();
  return base === "image/jpg" || base === "image/pjpeg" ? "image/jpeg" : base;
}

export async function validateImageBytes(
  bytes: Uint8Array,
  options: { declaredMimeType?: string | null; limits?: ImageLimits } = {},
): Promise<ImageValidationResult> {
  const limits = { ...IMAGE_LIMITS, ...options.limits };
  if (bytes.length === 0) return { ok: false, code: "empty", message: "The file is empty." };
  if (bytes.length > limits.maxBytes)
    return {
      ok: false,
      code: "too_large",
      message: `Images are limited to ${Math.round(limits.maxBytes / 1024 / 1024)} MB.`,
    };

  const sniffed = sniffFormat(bytes);
  if (sniffed === "svg")
    return {
      ok: false,
      code: "unsupported_format",
      message: "SVG files aren't accepted (they can contain scripts).",
    };
  if (sniffed === null || sniffed === "gif")
    return {
      ok: false,
      code: "unsupported_format",
      message: "Only PNG, JPEG and WebP images are accepted.",
    };

  const mimeType = IMAGE_MIME_TYPES[sniffed];
  const declared = normalizeMime(options.declaredMimeType);
  if (declared && declared !== mimeType)
    return {
      ok: false,
      code: "mime_mismatch",
      message: `The file says it is ${declared} but its contents are ${mimeType}.`,
    };

  const dims =
    sniffed === "png"
      ? pngDimensions(bytes)
      : sniffed === "jpeg"
        ? jpegDimensions(bytes)
        : webpDimensions(bytes);
  if (!dims) return { ok: false, code: "corrupt", message: "The image is damaged or incomplete." };
  const { width, height } = dims;
  if (
    width < limits.minDimension ||
    height < limits.minDimension ||
    width > limits.maxDimension ||
    height > limits.maxDimension ||
    width * height > limits.maxPixels
  ) {
    return {
      ok: false,
      code: "dimensions",
      message: `Images must be ${limits.minDimension}–${limits.maxDimension} px per side (this one is ${width}×${height}).`,
    };
  }
  return {
    ok: true,
    info: {
      format: sniffed,
      mimeType,
      width,
      height,
      byteSize: bytes.length,
      sha256: await sha256Hex(bytes),
    },
  };
}
