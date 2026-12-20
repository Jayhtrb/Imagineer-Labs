import { deflateSync } from "node:zlib";

/**
 * Self-contained generators for a Rigby2D character work file (.rigby).
 *
 * A `.rigby` file is a ZIP containing `project.json` (a `rigby-snapshot/1`
 * skeleton) and `images/<name>.png` for every region attachment. This module
 * emits an original geometric mascot ("Nova") using only zlib/Node built-ins,
 * so the capability can produce a genuine, licensed-clean character and
 * animation on any worker without redistributing the upstream demo characters
 * (NILA / Rigbytron are covered by a separate non-product demo licence).
 */

export interface Rigby2dCharacterOptions {
  name?: string;
  accent?: string;
  skin?: string;
}

type Rgb = [number, number, number];

function hexToRgb(hex: string, fallback: Rgb): Rgb {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return fallback;
  const n = parseInt(match[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// ─── CRC32 ──────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ─── Minimal RGBA raster ────────────────────────────────────────────────────

class Raster {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height * 4);
  }

  blend(x: number, y: number, rgb: Rgb, alpha: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || alpha <= 0) return;
    const i = (y * this.width + x) * 4;
    const p = this.pixels;
    const sa = Math.min(1, alpha);
    const da = p[i + 3]! / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) return;
    p[i] = Math.round((rgb[0] * sa + p[i]! * da * (1 - sa)) / outA);
    p[i + 1] = Math.round((rgb[1] * sa + p[i + 1]! * da * (1 - sa)) / outA);
    p[i + 2] = Math.round((rgb[2] * sa + p[i + 2]! * da * (1 - sa)) / outA);
    p[i + 3] = Math.round(outA * 255);
  }

  circle(cx: number, cy: number, r: number, rgb: Rgb): void {
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        this.blend(x, y, rgb, Math.max(0, Math.min(1, r - d + 0.5)));
      }
    }
  }

  roundRect(x: number, y: number, w: number, h: number, radius: number, rgb: Rgb): void {
    const r = Math.min(radius, w / 2, h / 2);
    for (let py = Math.floor(y); py < Math.ceil(y + h); py += 1) {
      for (let px = Math.floor(x); px < Math.ceil(x + w); px += 1) {
        const dx = Math.abs(px + 0.5 - (x + w / 2)) - (w / 2 - r);
        const dy = Math.abs(py + 0.5 - (y + h / 2)) - (h / 2 - r);
        const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) - r;
        const inside = Math.min(Math.max(dx, dy), 0);
        const dist = outside + inside;
        this.blend(px, py, rgb, Math.max(0, Math.min(1, -dist + 0.5)));
      }
    }
  }
}

// ─── PNG encoder (RGBA, 8-bit, filter 0) ─────────────────────────────────────

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export function encodePng(width: number, height: number, pixels: Uint8Array): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = deflateSync(raw, { level: 6 });
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", new Uint8Array(idat)),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

// ─── ZIP writer (stored entries) ─────────────────────────────────────────────

export function zipStore(entries: ReadonlyArray<{ path: string; bytes: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path);
    const data = entry.bytes;
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x21, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const centralOffset = offset;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);

  const total = centralOffset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (let i = 0; i < entries.length; i += 1) {
    out.set(locals[i]!, cursor);
    cursor += locals[i]!.length;
    out.set(entries[i]!.bytes, cursor);
    cursor += entries[i]!.bytes.length;
  }
  for (const central of centrals) {
    out.set(central, cursor);
    cursor += central.length;
  }
  out.set(eocd, cursor);
  return out;
}

// ─── Original character project ──────────────────────────────────────────────

interface PartImage {
  name: string;
  bytes: Uint8Array;
}

function makePart(
  parts: PartImage[],
  name: string,
  width: number,
  height: number,
  draw: (image: Raster) => void,
): { name: string; width: number; height: number } {
  const raster = new Raster(width, height);
  draw(raster);
  parts.push({ name, bytes: encodePng(width, height, raster.pixels) });
  return { name, width, height };
}

/**
 * Builds an original geometric mascot work file with `idle` and `wave` clips.
 * The character ("Nova") is generated from code and carries no upstream demo
 * content or licence restrictions.
 */
export function buildDefaultRigby2dCharacter(options: Rigby2dCharacterOptions = {}): {
  bytes: Uint8Array;
  doc: Record<string, unknown>;
  images: string[];
} {
  const name =
    (options.name?.trim() || "nova").replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48) || "nova";
  const accent = hexToRgb(options.accent ?? "#ff7a1a", [255, 122, 26]);
  const skin = hexToRgb(options.skin ?? "#ffd9bf", [255, 217, 191]);
  const navy: Rgb = [21, 32, 54];
  const white: Rgb = [247, 249, 252];

  const parts: PartImage[] = [];
  const body = makePart(parts, "body", 160, 208, (image) => {
    image.roundRect(14, 14, 132, 180, 46, accent);
    image.roundRect(40, 36, 80, 46, 20, navy);
    image.circle(62, 60, 7, white);
    image.circle(98, 60, 7, white);
  });
  const head = makePart(parts, "head", 192, 192, (image) => {
    image.circle(96, 96, 88, skin);
    image.roundRect(30, 58, 132, 56, 26, navy);
    image.circle(68, 86, 10, white);
    image.circle(124, 86, 10, white);
    image.roundRect(72, 126, 48, 12, 6, navy);
  });
  const arm = makePart(parts, "arm", 76, 186, (image) => {
    image.roundRect(16, 14, 44, 150, 22, accent);
    image.circle(38, 162, 24, skin);
  });
  const leg = makePart(parts, "leg", 86, 180, (image) => {
    image.roundRect(16, 14, 48, 138, 22, navy);
    image.roundRect(8, 136, 70, 36, 16, accent);
  });

  const attachmentsOf = (part: { name: string; width: number; height: number }) => [
    {
      name: part.name,
      image: part.name,
      x: 0,
      y: 0,
      rotation: 0,
      scale_x: 1,
      scale_y: 1,
      width: part.width,
      height: part.height,
    },
  ];

  const bones = [
    { name: "root", length: 0, x: 0, y: 0, rotation: 0, scale_x: 1, scale_y: 1 },
    {
      name: "body",
      parent: 0,
      length: body.height,
      x: 0,
      y: 160,
      rotation: 90,
      scale_x: 1,
      scale_y: 1,
    },
    {
      name: "head",
      parent: 1,
      length: 90,
      x: body.height - 10,
      y: 0,
      rotation: 0,
      scale_x: 1,
      scale_y: 1,
    },
    {
      name: "arm_l",
      parent: 1,
      length: arm.height - 20,
      x: body.height * 0.55,
      y: 70,
      rotation: 200,
      scale_x: 1,
      scale_y: 1,
    },
    {
      name: "arm_r",
      parent: 1,
      length: arm.height - 20,
      x: body.height * 0.55,
      y: -70,
      rotation: 160,
      scale_x: 1,
      scale_y: 1,
    },
    {
      name: "leg_l",
      parent: 0,
      length: leg.height - 20,
      x: -55,
      y: 18,
      rotation: 260,
      scale_x: 1,
      scale_y: 1,
    },
    {
      name: "leg_r",
      parent: 0,
      length: leg.height - 20,
      x: 55,
      y: 18,
      rotation: 280,
      scale_x: 1,
      scale_y: 1,
    },
  ];

  const slots = [
    {
      name: "leg_l",
      bone: 5,
      attachments: attachmentsOf(leg),
      attachment: leg.name,
      color: [1, 1, 1, 1],
    },
    {
      name: "leg_r",
      bone: 6,
      attachments: attachmentsOf(leg),
      attachment: leg.name,
      color: [0.93, 0.95, 0.98, 1],
    },
    {
      name: "arm_l",
      bone: 3,
      attachments: attachmentsOf(arm),
      attachment: arm.name,
      color: [1, 1, 1, 1],
    },
    {
      name: "arm_r",
      bone: 4,
      attachments: attachmentsOf(arm),
      attachment: arm.name,
      color: [0.93, 0.95, 0.98, 1],
    },
    {
      name: "body",
      bone: 1,
      attachments: attachmentsOf(body),
      attachment: body.name,
      color: [1, 1, 1, 1],
    },
    {
      name: "head",
      bone: 2,
      attachments: attachmentsOf(head),
      attachment: head.name,
      color: [1, 1, 1, 1],
    },
  ];

  const animations = [
    {
      name: "idle",
      duration: 2.4,
      bones: [
        {
          bone: 1,
          rotate: [
            { time: 0, value: 90 },
            { time: 0.6, value: 93 },
            { time: 1.2, value: 90 },
            { time: 1.8, value: 87 },
            { time: 2.4, value: 90 },
          ],
        },
        {
          bone: 2,
          rotate: [
            { time: 0, value: 0 },
            { time: 0.6, value: -3 },
            { time: 1.2, value: 0 },
            { time: 1.8, value: 3 },
            { time: 2.4, value: 0 },
          ],
        },
        {
          bone: 3,
          rotate: [
            { time: 0, value: 200 },
            { time: 1.2, value: 190 },
            { time: 2.4, value: 200 },
          ],
        },
        {
          bone: 4,
          rotate: [
            { time: 0, value: 160 },
            { time: 1.2, value: 170 },
            { time: 2.4, value: 160 },
          ],
        },
        {
          bone: 0,
          translate: [
            { time: 0, value: [0, 0] },
            { time: 1.2, value: [0, 10] },
            { time: 2.4, value: [0, 0] },
          ],
        },
      ],
    },
    {
      name: "wave",
      duration: 2,
      bones: [
        {
          bone: 4,
          rotate: [
            { time: 0, value: 160 },
            { time: 0.4, value: 105 },
            { time: 0.8, value: 145 },
            { time: 1.2, value: 105 },
            { time: 1.6, value: 145 },
            { time: 2, value: 160 },
          ],
        },
        {
          bone: 2,
          rotate: [
            { time: 0, value: 0 },
            { time: 0.5, value: -5 },
            { time: 1.5, value: 5 },
            { time: 2, value: 0 },
          ],
        },
        {
          bone: 3,
          rotate: [
            { time: 0, value: 200 },
            { time: 1, value: 192 },
            { time: 2, value: 200 },
          ],
        },
        {
          bone: 1,
          rotate: [
            { time: 0, value: 90 },
            { time: 1, value: 93 },
            { time: 2, value: 90 },
          ],
        },
      ],
    },
  ];

  const doc: Record<string, unknown> = {
    format: "rigby-snapshot/1",
    name,
    bones,
    slots,
    animations,
    images: parts.map((part) => ({
      name: part.name,
      width:
        part.name === body.name
          ? body.width
          : part.name === head.name
            ? head.width
            : part.name === arm.name
              ? arm.width
              : leg.width,
      height:
        part.name === body.name
          ? body.height
          : part.name === head.name
            ? head.height
            : part.name === arm.name
              ? arm.height
              : leg.height,
    })),
    header: { fps: 30, x: -200, y: 0, width: 400, height: 520 },
  };

  const encoder = new TextEncoder();
  const bytes = zipStore([
    { path: "project.json", bytes: encoder.encode(JSON.stringify(doc, null, 2)) },
    ...parts.map((part) => ({ path: `images/${part.name}.png`, bytes: part.bytes })),
  ]);
  return { bytes, doc, images: parts.map((part) => part.name) };
}
