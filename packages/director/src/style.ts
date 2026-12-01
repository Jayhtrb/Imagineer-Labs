import type { PALETTES, MUSIC_MOODS } from "./schemas";

export interface Palette {
  background: string;
  surface: string;
  primary: string;
  accent: string;
  text: string;
  muted: string;
}

/** Curated palettes so generated videos always look intentional. `brand` = Imagineer Labs. */
export const PALETTE_PRESETS: Record<(typeof PALETTES)[number], Palette> = {
  brand: {
    background: "#0b0c0f",
    surface: "#1a1d24",
    primary: "#ff6b1a",
    accent: "#8b4dff",
    text: "#f5f6f8",
    muted: "#a6adbb",
  },
  sunset: {
    background: "#1a0f14",
    surface: "#2a1720",
    primary: "#ff7a45",
    accent: "#ff3d7f",
    text: "#fff4ee",
    muted: "#d7b4a8",
  },
  ocean: {
    background: "#06141f",
    surface: "#0d2433",
    primary: "#2dd4bf",
    accent: "#3b82f6",
    text: "#eefaff",
    muted: "#9ab8c8",
  },
  mono: {
    background: "#0f0f10",
    surface: "#1d1d20",
    primary: "#f5f5f5",
    accent: "#8a8a92",
    text: "#ffffff",
    muted: "#a1a1aa",
  },
  neon: {
    background: "#07060f",
    surface: "#141028",
    primary: "#c6ff3d",
    accent: "#ff3df2",
    text: "#f7f7ff",
    muted: "#a7a3c7",
  },
  paper: {
    background: "#f4efe6",
    surface: "#e8e0d2",
    primary: "#d9480f",
    accent: "#5f3dc4",
    text: "#1c1b19",
    muted: "#5c5650",
  },
};

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 3) {
    const n =
      (text.charCodeAt(i) << 16) |
      ((text.charCodeAt(i + 1) || 0) << 8) |
      (text.charCodeAt(i + 2) || 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    out += i + 1 < text.length ? B64[(n >> 6) & 63]! : "=";
    out += i + 2 < text.length ? B64[n & 63]! : "=";
  }
  return out;
}

/**
 * Procedural abstract artwork (SVG data URI) — the Director's stand-in for
 * imagery. Deterministic per seed and palette; no image-generation APIs.
 */
export function proceduralArtwork(seed: number, palette: Palette, size = 600): string {
  const rand = (() => {
    let s = seed >>> 0 || 1;
    return () =>
      ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)) >>> 0) /
      4294967296;
  })();
  const colors = [palette.primary, palette.accent, palette.muted, palette.surface];
  const n = 5;
  const step = size / n;
  const shapes: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const x = c * step;
      const y = r * step;
      const color = colors[Math.floor(rand() * colors.length)];
      const kind = Math.floor(rand() * 3);
      const opacity = (0.55 + rand() * 0.45).toFixed(2);
      if (kind === 0)
        shapes.push(
          `<circle cx="${x + step / 2}" cy="${y + step / 2}" r="${step * 0.38}" fill="${color}" opacity="${opacity}"/>`,
        );
      else if (kind === 1)
        shapes.push(
          `<path d="M${x} ${y + step}A${step} ${step} 0 0 1 ${x + step} ${y}L${x + step} ${y + step}Z" fill="${color}" opacity="${opacity}"/>`,
        );
      else
        shapes.push(
          `<rect x="${x + step * 0.15}" y="${y + step * 0.15}" width="${step * 0.7}" height="${step * 0.7}" rx="${step * 0.2}" fill="${color}" opacity="${opacity}"/>`,
        );
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${palette.surface}"/>${shapes.join("")}</svg>`;
  return `data:image/svg+xml;base64,${base64(svg)}`;
}

const PROGRESSIONS: Record<
  Exclude<(typeof MUSIC_MOODS)[number], "none">,
  {
    chords: number[][];
    wave: "triangle" | "sine" | "square" | "sawtooth";
    arp: boolean;
    gain: number;
  }
> = {
  uplifting: {
    chords: [
      [48, 55, 60, 64],
      [43, 50, 55, 59],
      [45, 52, 57, 60],
      [41, 48, 53, 57],
    ],
    wave: "triangle",
    arp: true,
    gain: 0.2,
  },
  calm: {
    chords: [
      [48, 55, 62, 64],
      [45, 52, 59, 60],
      [41, 48, 55, 57],
      [43, 50, 57, 59],
    ],
    wave: "sine",
    arp: false,
    gain: 0.22,
  },
  dramatic: {
    chords: [
      [45, 52, 57, 60],
      [41, 48, 53, 57],
      [43, 50, 55, 58],
      [40, 47, 52, 56],
    ],
    wave: "sawtooth",
    arp: false,
    gain: 0.12,
  },
  playful: {
    chords: [
      [48, 52, 55, 60],
      [53, 57, 60, 65],
      [55, 59, 62, 67],
      [48, 52, 55, 60],
    ],
    wave: "square",
    arp: true,
    gain: 0.1,
  },
  corporate: {
    chords: [
      [48, 55, 60, 64],
      [45, 52, 57, 60],
      [41, 48, 53, 57],
      [43, 50, 55, 59],
    ],
    wave: "triangle",
    arp: false,
    gain: 0.18,
  },
};

/** A code-generated soundtrack for a mood (video-core synth notes). */
export function moodSoundtrack(mood: (typeof MUSIC_MOODS)[number], seconds: number, bpm: number) {
  if (mood === "none") return null;
  const p = PROGRESSIONS[mood];
  const bar = (60 / bpm) * 4;
  const notes: { time: number; duration: number; midi: number; velocity: number }[] = [];
  for (let b = 0; b * bar < seconds; b++) {
    const chord = p.chords[b % p.chords.length]!;
    const t = b * bar;
    for (const midi of chord) notes.push({ time: t, duration: bar * 0.96, midi, velocity: 0.32 });
    if (p.arp) {
      for (let i = 0; i < 8 && t + (i * bar) / 8 < seconds; i++) {
        notes.push({
          time: t + (i * bar) / 8,
          duration: bar / 10,
          midi: chord[i % 4]! + 12,
          velocity: 0.4,
        });
      }
    }
    if (notes.length > 4500) break;
  }
  return {
    kind: "synth" as const,
    durationSeconds: Math.min(600, Math.ceil(seconds) + 1),
    waveform: p.wave,
    attack: 0.03,
    release: 0.5,
    gain: p.gain,
    notes,
  };
}
