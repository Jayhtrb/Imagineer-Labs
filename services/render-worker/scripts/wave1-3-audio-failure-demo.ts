/**
 * Wave 1.3 deliberate audio-assembly failure demo.
 *
 * Builds a real 6s narration clip in two windows (0.3–2.2s, 3.2–5.2s), then:
 *  1. corrupts the assembled MP4 so the audio stream ends at 2.5s while the
 *     video continues to 6s (a truncated/early-ending audio assembly);
 *  2. runs the real final-video validator (`validateAudioIntegrity`) and shows
 *     the exact errors it detects;
 *  3. repairs the assembly by muxing the complete audio track and re-validates
 *     (passes with intentional silence after the last narration, not an error).
 *
 * Run from services/render-worker: pnpm exec tsx scripts/wave1-3-audio-failure-demo.ts
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertComposition, createBlankComposition } from "@imagineer/video-core";
import { validateAudioIntegrity } from "../src/audio-integrity";

const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";
const FPS = 30;
const WINDOWS = [
  { startSeconds: 0.3, endSeconds: 2.2 },
  { startSeconds: 3.2, endSeconds: 5.2 },
];

function wav(durationSeconds: number, tones: typeof WINDOWS): Buffer {
  const sampleRate = 48_000;
  const channels = 2;
  const totalSamples = Math.round(durationSeconds * sampleRate);
  const data = Buffer.alloc(totalSamples * channels * 2);
  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    let amplitude = 0;
    for (const tone of tones) {
      if (t >= tone.startSeconds && t < tone.endSeconds) {
        amplitude = 0.25 * Math.sin(2 * Math.PI * 440 * t);
        break;
      }
    }
    const sample = Math.round(amplitude * 32767);
    for (let channel = 0; channel < channels; channel += 1) {
      data.writeInt16LE(sample, (i * channels + channel) * 2);
    }
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function ffmpeg(args: string[]): void {
  const result = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr}`);
}

function composition() {
  const base = createBlankComposition("Wave 1.3 audio failure demo", 160, 90, FPS);
  return assertComposition({
    ...base,
    scenes: [
      { id: "a", durationInFrames: 90, layers: [] },
      { id: "b", durationInFrames: 90, layers: [] },
    ],
    assets: {
      vo1: {
        kind: "voice",
        generationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        durationMs: 1900,
      },
      vo2: {
        kind: "voice",
        generationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        durationMs: 2000,
      },
    },
    audio: [
      {
        id: "vo1",
        assetId: "vo1",
        role: "voiceover",
        sceneId: "a",
        startFrame: 9,
        trimStartSeconds: 0,
      },
      {
        id: "vo2",
        assetId: "vo2",
        role: "voiceover",
        sceneId: "b",
        startFrame: 6,
        trimStartSeconds: 0,
      },
    ],
  });
}

async function main(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "wave13-audio-failure-"));
  try {
    const videoOnly = join(dir, "video.mp4");
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      "color=c=0x102030:s=160x90:r=30:d=6",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-t",
      "6",
      videoOnly,
    ]);

    const fullWav = join(dir, "full.wav");
    await writeFile(fullWav, wav(6, WINDOWS));
    const healthy = join(dir, "healthy.mp4");
    ffmpeg([
      "-i",
      videoOnly,
      "-i",
      fullWav,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      "6",
      "-movflags",
      "+faststart",
      healthy,
    ]);

    // Deliberate failure: audio only carries the first 2.5 seconds; the second
    // narration window (3.2–5.2s) is missing while the video continues to 6s.
    const cutWav = join(dir, "cut.wav");
    await writeFile(cutWav, wav(2.5, [{ startSeconds: 0.3, endSeconds: 2.2 }]));
    const corrupted = join(dir, "audio-cut-at-2.5s.mp4");
    ffmpeg([
      "-i",
      videoOnly,
      "-i",
      cutWav,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      "6",
      "-movflags",
      "+faststart",
      corrupted,
    ]);

    const compositionFixture = composition();
    const before = await validateAudioIntegrity(corrupted, {
      composition: compositionFixture,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    // Recovery: re-mux the same video with the complete narration track.
    const repaired = join(dir, "repaired.mp4");
    ffmpeg([
      "-i",
      videoOnly,
      "-i",
      fullWav,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      "6",
      "-movflags",
      "+faststart",
      repaired,
    ]);
    const after = await validateAudioIntegrity(repaired, {
      composition: compositionFixture,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    const summarize = (result: typeof before) => ({
      ok: result.ok,
      audioStreams: result.audioStreams,
      audioDurationSeconds: result.audioDurationSeconds,
      videoDurationSeconds: result.videoDurationSeconds,
      expectedNarrationWindows: result.expectedNarrationWindows,
      coverageRatio: result.coverageRatio,
      errors: result.errors.map((issue) => `${issue.code}: ${issue.message}`),
      warnings: result.warnings.map((issue) => `${issue.code}: ${issue.message}`),
      intentionalSilences: result.intentionalSilences,
      unexpectedSilentWindows: result.unexpectedSilentWindows,
    });
    console.log(
      JSON.stringify(
        {
          demo: "deliberate audio-assembly failure (audio stream cut at 2.5s; second narration window 3.2–5.2s missing) followed by a repaired full-audio re-mux",
          corrupted: summarize(before),
          repaired: summarize(after),
        },
        null,
        2,
      ),
    );
    if (before.ok || !after.ok) process.exitCode = 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
