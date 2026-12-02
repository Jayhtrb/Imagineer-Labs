import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MetadataError,
  orientationOnlyTiff,
  readExifOrientation,
  stripImageMetadata,
  validateImageBytes,
  type ImageFormat,
} from "../index";

const dir = fileURLToPath(new URL("./fixtures/", import.meta.url));
const fixture = (name: string) => new Uint8Array(readFileSync(join(dir, name)));
const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

/** Optional: write outputs for an external decoder check (see docs/VISUAL_ASSETS.md). */
function dump(name: string, bytes: Uint8Array) {
  const out = process.env.STRIP_OUT_DIR;
  if (!out) return;
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, name), bytes);
}

const PRIVATE = ["SecretCam", "SN123456", "SECRET", "xmpmeta", "<script>", "2026:11:30"];

describe.each([
  ["photo-gps.jpg", "jpeg", 6, "ICC_PROFILE"],
  ["photo-gps.png", "png", 3, "iCCP"],
  ["photo-gps.webp", "webp", 8, "ICCP"],
] as const)("stripping %s", (name, format, orientation, colourMarker) => {
  const original = fixture(name);
  const result = stripImageMetadata(original, format as ImageFormat);
  dump(name, result.bytes);

  it("removes GPS, camera details, timestamps, XMP, comments and trailing data", () => {
    expect(PRIVATE.some((s) => text(original).includes(s))).toBe(true);
    for (const secret of PRIVATE) expect(text(result.bytes)).not.toContain(secret);
    // GPS IFD pointer (tag 0x8825) is gone along with the full EXIF block.
    expect(result.removed.some((r) => /Exif|eXIf|EXIF/.test(r))).toBe(true);
    expect(result.bytes.length).toBeLessThan(original.length);
  });

  it("keeps the orientation as a minimal EXIF block, and the colour profile", () => {
    expect(result.orientation).toBe(orientation);
    expect(text(result.bytes)).toContain(colourMarker);
    // The rewritten EXIF holds exactly one tag: Orientation.
    const mm = text(result.bytes).indexOf("MM\u0000*");
    expect(mm).toBeGreaterThan(0);
    const tiff = result.bytes.subarray(mm, mm + 26);
    expect(readExifOrientation(tiff)).toBe(orientation);
    expect(tiff[9]).toBe(1); // one IFD entry
  });

  it("turns a file with an appended payload into a strictly valid image of the same size", async () => {
    // The raw JPEG/PNG fixtures carry bytes after their end marker, which strict
    // validation refuses; the stripped files pass.
    if (format !== "webp")
      expect(await validateImageBytes(original)).toMatchObject({ ok: false, code: "corrupt" });
    expect(await validateImageBytes(result.bytes)).toMatchObject({
      ok: true,
      info: { format, width: 32, height: 24 },
    });
  });
});

describe("pixel data is untouched", () => {
  it("copies the JPEG scan data byte for byte", () => {
    const original = fixture("photo-gps.jpg");
    const stripped = stripImageMetadata(original, "jpeg").bytes;
    const scan = (b: Uint8Array) => {
      const s = text(b);
      const start = s.indexOf("ÿÚ");
      return s.slice(start, s.indexOf("ÿÙ", start) + 2);
    };
    expect(scan(stripped)).toBe(scan(original));
    expect(text(stripped).endsWith("ÿÙ")).toBe(true);
  });

  it("leaves images without private metadata byte-identical", () => {
    for (const [name, format] of [
      ["plain.jpg", "jpeg"],
      ["plain.webp", "webp"],
    ] as const) {
      const original = fixture(name);
      const result = stripImageMetadata(original, format);
      expect(Buffer.from(result.bytes).equals(Buffer.from(original))).toBe(true);
      expect(result.orientation).toBeNull();
      expect(result.removed).toEqual([]);
    }
  });
});

describe("EXIF orientation parsing", () => {
  it("round-trips every orientation value", () => {
    for (let o = 1; o <= 8; o++) expect(readExifOrientation(orientationOnlyTiff(o))).toBe(o);
  });

  it("rejects malformed EXIF instead of silently dropping orientation", () => {
    const badJpeg = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe1,
      0x00,
      0x10,
      ...Buffer.from("Exif\0\0"),
      ...Buffer.from("XXXXXXXX"),
      0xff,
      0xd9,
    ]);
    expect(() => stripImageMetadata(badJpeg, "jpeg")).toThrow(MetadataError);
    const badValue = orientationOnlyTiff(1);
    badValue[19] = 9;
    expect(() => readExifOrientation(badValue)).toThrow(/orientation is invalid/);
    expect(
      readExifOrientation(new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0])),
    ).toBeNull();
  });

  it("rejects damaged structures", () => {
    const jpeg = fixture("plain.jpg");
    expect(() => stripImageMetadata(jpeg.subarray(0, 30), "jpeg")).toThrow(MetadataError);
    const png = fixture("photo-gps.png");
    expect(() => stripImageMetadata(png.subarray(0, 60), "png")).toThrow(MetadataError);
  });
});
