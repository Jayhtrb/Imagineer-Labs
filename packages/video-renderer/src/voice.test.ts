import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertComposition, wavFromPcm16, type CompositionInput } from "@imagineer/video-core";
import { afterAll, describe, expect, it, vi } from "vitest";
import { AssetError } from "./assets";
import { buildFfmpegArgs, duckingExpression } from "./ffmpeg";
import { renderVideo } from "./render";
import { resolveAudioTracks } from "@imagineer/video-core";

const GEN = "6f1c2c3e-1111-4a2b-9c3d-1234567890ab";
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "voice-render-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** 1 s of a loud 300 Hz tone as 24 kHz WAV — stands in for generated speech. */
function toneWav(seconds = 1) {
  const n = 24_000 * seconds;
  const pcm = new Uint8Array(n * 2);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < n; i++)
    view.setInt16(i * 2, Math.sin((2 * Math.PI * 300 * i) / 24_000) * 0x5fff, true);
  return wavFromPcm16(pcm, 24_000);
}

function spec(overrides: Partial<CompositionInput> = {}): CompositionInput {
  return {
    schemaVersion: 1,
    name: "Voice",
    width: 96,
    height: 54,
    fps: 10,
    scenes: [
      { id: "a", durationInFrames: 20, background: "#000000", layers: [] },
      { id: "b", durationInFrames: 20, background: "#111111", layers: [] },
    ],
    assets: {
      music: {
        kind: "synth",
        durationSeconds: 4,
        waveform: "sine",
        gain: 0.6,
        notes: [{ time: 0, duration: 4, midi: 57, velocity: 1 }],
      },
      line: { kind: "voice", generationId: GEN, durationMs: 1000 },
    },
    audio: [
      { id: "music", assetId: "music", role: "music" },
      { id: "vo", assetId: "line", role: "voiceover", sceneId: "b", startFrame: 5 },
    ],
    ...overrides,
  };
}

describe("voice-aware mixing", () => {
  it("builds a ducking expression matching the speech windows", () => {
    const c = assertComposition(spec());
    const expr = duckingExpression(c, resolveAudioTracks(c))!;
    // Voice: scene b starts at 2.0 s, +0.5 s offset, 1 s long; fade 6 frames = 0.6 s.
    expect(expr).toBe(
      "(1-0.7000*clip(min((t-(2.5000-0.6000))/0.6000,((3.5000+0.6000)-t)/0.6000),0,1))",
    );
    const off = assertComposition(spec({ audioMix: { ducking: { enabled: false } } }));
    expect(duckingExpression(off, resolveAudioTracks(off))).toBeNull();
  });

  it("delays scene-anchored voice and applies bus levels", () => {
    const c = assertComposition(spec({ audioMix: { voiceover: 1.5 } }));
    const args = buildFfmpegArgs({
      composition: c,
      durationInFrames: 40,
      output: "/o.mp4",
      audio: c.audio.map((track, i) => ({ track, path: `/${i}.wav` })),
      subtitlesPath: null,
    }).join(" ");
    expect(args).toContain(
      "[2:a]atrim=start=0.0000:duration=1.0000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume=1.500,adelay=2500:all=1[a1]",
    );
    expect(args).toMatch(/\[1:a\][^[]*adelay=0|\[1:a\][^[]*volume='\(1-0\.7000/);
  });

  it("requires a resolver for voice assets", async () => {
    await expect(
      renderVideo({ composition: spec(), output: join(dir, "x.mp4") }),
    ).rejects.toBeInstanceOf(AssetError);
  });

  it.skipIf(!hasFfmpeg)(
    "renders voice audio at the right time and ducks the music under it",
    async () => {
      const output = join(dir, "voice.mp4");
      const resolver = vi.fn(async () => toneWav());
      await renderVideo({ composition: spec(), output, assets: { resolveVoiceAsset: resolver } });
      expect(resolver).toHaveBeenCalledWith(expect.objectContaining({ generationId: GEN }));

      // Loudness of the 300 Hz voice band and the 220 Hz (A3) music band per window.
      const measure = (start: number, duration: number, band: number) => {
        const r = spawnSync("ffmpeg", [
          "-hide_banner",
          "-ss",
          String(start),
          "-t",
          String(duration),
          "-i",
          output,
          "-af",
          `bandpass=f=${band}:w=30,volumedetect`,
          "-f",
          "null",
          "-",
        ]);
        const match = /mean_volume: (-?[\d.]+) dB/.exec(r.stderr.toString());
        return Number(match?.[1] ?? -99);
      };
      const voiceBefore = measure(0.5, 1, 300);
      const voiceDuring = measure(2.7, 0.6, 300);
      const musicBefore = measure(0.5, 1, 220);
      const musicDuring = measure(2.7, 0.6, 220);
      expect(voiceDuring - voiceBefore).toBeGreaterThan(20); // voice is absent before 2.5 s
      expect(musicBefore - musicDuring).toBeGreaterThan(6); // ~-10 dB ducking (0.3 gain)
    },
  );
});
