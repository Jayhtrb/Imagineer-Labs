import { describe, expect, it } from "vitest";
import { encodeWav, midiToFrequency, synthesize, synthesizeWav } from "../audio";
import { createDemoArtwork, createDemoComposition } from "../demo";
import { linearGradientVector } from "../fill";
import { assertComposition } from "../schema";
import { toSrt, toWebVtt } from "../subtitles";
import { getCompositionDuration } from "../timeline";

describe("subtitles export", () => {
  const c = {
    fps: 30,
    subtitles: [
      { startFrame: 45, endFrame: 90, text: "Second --> cue" },
      { startFrame: 0, endFrame: 30, text: "First" },
    ],
  };

  it("writes WebVTT", () => {
    expect(toWebVtt(c)).toBe(
      "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nFirst\n\n00:00:01.500 --> 00:00:03.000\nSecond → cue\n",
    );
  });

  it("writes SRT", () => {
    expect(toSrt(c)).toBe(
      "1\n00:00:00,000 --> 00:00:01,000\nFirst\n\n2\n00:00:01,500 --> 00:00:03,000\nSecond → cue\n",
    );
  });
});

describe("procedural audio", () => {
  const asset = {
    kind: "synth" as const,
    durationSeconds: 0.5,
    waveform: "sine" as const,
    attack: 0.01,
    release: 0.05,
    gain: 0.5,
    notes: [{ time: 0, duration: 0.2, midi: 69, velocity: 1 }],
  };

  it("maps MIDI notes to frequencies", () => {
    expect(midiToFrequency(69)).toBe(440);
    expect(midiToFrequency(81)).toBeCloseTo(880);
  });

  it("is deterministic, bounded and silent after the note", () => {
    const a = synthesize(asset, 8000);
    const b = synthesize(asset, 8000);
    expect(a).toEqual(b);
    expect(a.length).toBe(4000);
    expect(Math.max(...a.map(Math.abs))).toBeLessThanOrEqual(1);
    expect(Math.max(...a.slice(0, 1600).map(Math.abs))).toBeGreaterThan(0.1);
    expect(Math.max(...a.slice(3000).map(Math.abs))).toBeLessThan(0.01);
  });

  it("encodes a valid 16-bit mono WAV", () => {
    const wav = synthesizeWav(asset, 8000);
    const view = new DataView(wav.buffer);
    const text = (o: number, n: number) => String.fromCharCode(...wav.slice(o, o + n));
    expect(text(0, 4)).toBe("RIFF");
    expect(text(8, 4)).toBe("WAVE");
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(8000);
    expect(view.getUint32(40, true)).toBe(8000);
    expect(encodeWav(new Float32Array([2, -2]), 8000).length).toBe(48);
  });
});

describe("demo composition", () => {
  it("uses every layer type, all transitions, audio and subtitles", () => {
    const demo = assertComposition(createDemoComposition());
    const layers = demo.scenes.flatMap((s) => s.layers);
    expect(new Set(layers.map((l) => l.type))).toEqual(new Set(["text", "shape", "image"]));
    expect(new Set(demo.scenes.map((s) => s.transitionIn?.type).filter(Boolean))).toEqual(
      new Set(["slide", "wipe", "fade", "zoom"]),
    );
    expect(demo.audio).toHaveLength(1);
    expect(demo.subtitles.length).toBeGreaterThanOrEqual(5);
    const seconds = getCompositionDuration(demo) / demo.fps;
    expect(seconds).toBeGreaterThan(12);
    expect(seconds).toBeLessThan(16);
    // Subtitles stay inside the video.
    expect(Math.max(...demo.subtitles.map((s) => s.endFrame))).toBeLessThanOrEqual(
      getCompositionDuration(demo),
    );
    // Spec stays small because media is generated, not embedded as video/audio.
    expect(JSON.stringify(demo).length).toBeLessThan(60_000);
  });

  it("generates a decodable SVG artwork", () => {
    const uri = createDemoArtwork(120);
    expect(uri.startsWith("data:image/svg+xml;base64,")).toBe(true);
    const svg = new TextDecoder().decode(
      Uint8Array.from(atob(uri.split(",")[1]!), (ch) => ch.charCodeAt(0)),
    );
    expect(svg).toMatch(/^<svg[^>]+width="120"/);
    expect(svg.endsWith("</svg>")).toBe(true);
  });

  it("maps gradient angles", () => {
    expect(linearGradientVector(90)).toEqual({ x1: 0, y1: 0.5, x2: 1, y2: 0.5 });
    const down = linearGradientVector(180);
    expect(down.y1).toBeCloseTo(0);
    expect(down.y2).toBeCloseTo(1);
  });
});

describe("WAV utilities", () => {
  it("wraps PCM and reads it back with an exact duration", async () => {
    const { parseWav, wavFromPcm16 } = await import("../audio");
    const pcm = new Uint8Array(24_000 * 2 * 1.5); // 1.5 s of 24 kHz mono 16-bit silence
    const wav = wavFromPcm16(pcm, 24_000);
    expect(parseWav(wav)).toEqual({
      sampleRate: 24_000,
      channels: 1,
      bitsPerSample: 16,
      dataBytes: pcm.length,
      dataOffset: 44,
      durationMs: 1500,
    });
  });

  it("handles extra chunks, streaming sizes and junk", async () => {
    const { parseWav, wavFromPcm16, synthesizeWav } = await import("../audio");
    const wav = wavFromPcm16(new Uint8Array(8000), 8000);
    // Insert a LIST chunk before "data" and mark the data size as unknown.
    const list = new Uint8Array([...new TextEncoder().encode("LIST"), 4, 0, 0, 0, 1, 2, 3, 4]);
    const withList = new Uint8Array([...wav.subarray(0, 36), ...list, ...wav.subarray(36)]);
    new DataView(withList.buffer).setUint32(36 + list.length + 4, 0xffffffff, true);
    expect(parseWav(withList)?.durationMs).toBe(500);
    expect(parseWav(new TextEncoder().encode("ID3 not a wav file"))).toBeNull();
    expect(
      parseWav(
        synthesizeWav(
          {
            kind: "synth",
            durationSeconds: 0.25,
            waveform: "sine",
            attack: 0.01,
            release: 0.01,
            gain: 0.5,
            notes: [],
          },
          8000,
        ),
      )?.durationMs,
    ).toBe(250);
  });
});
