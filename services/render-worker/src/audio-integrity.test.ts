import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertComposition, createBlankComposition } from "@imagineer/video-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  audioProbeFailure,
  computeRmsWindows,
  expectedNarrationWindows,
  validateAudioIntegrity,
  type AudioIntegrityResult,
} from "./audio-integrity";

const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";
const hasFfmpeg =
  spawnSync(FFMPEG, ["-version"], { stdio: "ignore" }).status === 0 &&
  spawnSync(FFPROBE, ["-version"], { stdio: "ignore" }).status === 0;

const FPS = 30;
const VOICE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VOICE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

interface ToneWindow {
  startSeconds: number;
  endSeconds: number;
  frequency?: number;
  amplitude?: number;
}

function errorCodes(result: AudioIntegrityResult): string[] {
  return result.errors.map((issue) => issue.code);
}

function warningCodes(result: AudioIntegrityResult): string[] {
  return result.warnings.map((issue) => issue.code);
}

/** Builds a 16-bit PCM WAV whose tone windows are audible sine bursts. */
function buildWav(options: {
  durationSeconds: number;
  sampleRate?: number;
  channels?: number;
  tones?: ToneWindow[];
}): Buffer {
  const sampleRate = options.sampleRate ?? 48_000;
  const channels = options.channels ?? 2;
  const tones = options.tones ?? [];
  const totalSamples = Math.round(options.durationSeconds * sampleRate);
  const data = Buffer.alloc(totalSamples * channels * 2);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    let amplitude = 0;
    for (const tone of tones) {
      if (t >= tone.startSeconds && t < tone.endSeconds) {
        amplitude =
          (tone.amplitude ?? 0.25) * Math.sin(2 * Math.PI * (tone.frequency ?? 440) * t);
        break;
      }
    }
    const sample = Math.max(-32768, Math.min(32767, Math.round(amplitude * 32767)));
    for (let channel = 0; channel < channels; channel++) {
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

function runFfmpeg(args: string[]): void {
  const result = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed: ${result.stderr || result.status}`);
  }
}

/** Encodes a synthetic MP4: colored video of `videoSeconds` plus optional audio. */
async function makeVideo(
  dir: string,
  name: string,
  options: {
    videoSeconds: number;
    audioSeconds?: number;
    tones?: ToneWindow[];
    sampleRate?: number;
    channels?: number;
  },
): Promise<string> {
  const output = join(dir, `${name}.mp4`);
  const args = [
    "-f",
    "lavfi",
    "-i",
    `color=c=0x102030:s=160x90:r=${FPS}:d=${options.videoSeconds}`,
  ];
  if (options.audioSeconds !== undefined) {
    const wavPath = join(dir, `${name}.wav`);
    await writeFile(
      wavPath,
      buildWav({
        durationSeconds: options.audioSeconds,
        sampleRate: options.sampleRate,
        channels: options.channels,
        tones: options.tones,
      }),
    );
    const sampleRate = options.sampleRate ?? 48_000;
    const channels = options.channels ?? 2;
    args.push(
      "-i",
      wavPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      sampleRate >= 48_000 ? "128k" : "64k",
      "-ar",
      String(sampleRate),
      "-ac",
      String(channels),
      "-movflags",
      "+faststart",
      "-t",
      String(options.videoSeconds),
      output,
    );
  } else {
    args.push(
      "-map",
      "0:v:0",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-t",
      String(options.videoSeconds),
      output,
    );
  }
  runFfmpeg(args);
  return output;
}

const SCENES = [
  { id: "a", durationInFrames: 90, layers: [] },
  { id: "b", durationInFrames: 90, layers: [] },
];

interface VoiceFixture {
  id: string;
  assetId: string;
  /** Relative to the scene start when sceneId is set; absolute otherwise. */
  startSeconds: number;
  durationMs?: number;
  sceneId?: string;
  role?: "voiceover" | "dialogue";
  trimStartSeconds?: number;
  durationInFrames?: number;
}

/** Builds a validated 6 s, 30 fps narration composition (two 3 s scenes). */
function narrationComposition(options: {
  voice: VoiceFixture[];
  music?: { durationSeconds: number };
  subtitles?: Array<{ startSeconds: number; endSeconds: number; text: string }>;
}): ReturnType<typeof assertComposition> {
  const base = createBlankComposition("audio integrity fixture", 160, 90, FPS);
  const assets: Record<string, unknown> = {};
  const audio: Array<Record<string, unknown>> = [];
  for (const voice of options.voice) {
    assets[voice.assetId] = {
      kind: "voice",
      generationId: voice.assetId === "vo2" ? VOICE_B : VOICE_A,
      durationMs: voice.durationMs ?? 1900,
    };
    audio.push({
      id: voice.id,
      assetId: voice.assetId,
      role: voice.role ?? "voiceover",
      ...(voice.sceneId ? { sceneId: voice.sceneId } : {}),
      startFrame: Math.round(voice.startSeconds * FPS),
      ...(voice.trimStartSeconds !== undefined
        ? { trimStartSeconds: voice.trimStartSeconds }
        : {}),
      ...(voice.durationInFrames !== undefined
        ? { durationInFrames: voice.durationInFrames }
        : {}),
    });
  }
  if (options.music) {
    assets.music = {
      kind: "synth",
      durationSeconds: options.music.durationSeconds,
      waveform: "sine",
      notes: [],
    };
    audio.push({ id: "music", assetId: "music", role: "music", startFrame: 0 });
  }
  return assertComposition({
    ...base,
    scenes: SCENES,
    assets,
    audio,
    subtitles: (options.subtitles ?? []).map((cue) => ({
      startFrame: Math.round(cue.startSeconds * FPS),
      endFrame: Math.round(cue.endSeconds * FPS),
      text: cue.text,
    })),
  });
}

/** Two narration windows: 0.3–2.2 s (scene a) and 3.2–5.2 s (scene b). */
function twoWindowNarration() {
  return narrationComposition({
    voice: [
      { id: "vo1", assetId: "vo1", sceneId: "a", startSeconds: 0.3, durationMs: 1900 },
      { id: "vo2", assetId: "vo2", sceneId: "b", startSeconds: 0.2, durationMs: 2000 },
    ],
  });
}

describe("expected narration windows (pure)", () => {
  it("derives scene-anchored voiceover/dialogue windows from asset durations", () => {
    const composition = twoWindowNarration();
    expect(expectedNarrationWindows(composition)).toEqual([
      { sceneId: "a", startSeconds: 0.3, endSeconds: 2.2, role: "voiceover" },
      { sceneId: "b", startSeconds: 3.2, endSeconds: 5.2, role: "voiceover" },
    ]);
  });

  it("applies trimStartSeconds, clamps to the scene end, and honours durationInFrames", () => {
    const composition = narrationComposition({
      voice: [
        // 3 s asset minus 0.5 s trim = 2.5 s from 0.3 s → 2.8 s (inside scene a).
        {
          id: "trimmed",
          assetId: "vo1",
          sceneId: "a",
          startSeconds: 0.3,
          durationMs: 3000,
          trimStartSeconds: 0.5,
          role: "dialogue",
        },
        // 6 s asset from 0.3 s would reach 6.3 s, but scene a ends at 3 s.
        { id: "long", assetId: "long", sceneId: "a", startSeconds: 0.3, durationMs: 6000 },
        // Explicit durationInFrames shortens the window to 1 s.
        {
          id: "short",
          assetId: "short",
          sceneId: "b",
          startSeconds: 1,
          durationMs: 2000,
          durationInFrames: 30,
        },
      ],
    });
    expect(expectedNarrationWindows(composition)).toEqual([
      { sceneId: "a", startSeconds: 0.3, endSeconds: 2.8, role: "dialogue" },
      { sceneId: "a", startSeconds: 0.3, endSeconds: 3, role: "voiceover" },
      { sceneId: "b", startSeconds: 4, endSeconds: 5, role: "voiceover" },
    ]);
  });

  it("falls back to the scene window when the asset duration is unknown", () => {
    const base = createBlankComposition("audio asset fallback", 160, 90, FPS);
    const composition = assertComposition({
      ...base,
      scenes: SCENES,
      assets: { musicFile: { kind: "audio", src: "data:audio/wav;base64,AAAA" } },
      audio: [
        {
          id: "vo",
          assetId: "musicFile",
          role: "voiceover",
          sceneId: "a",
          startFrame: 9,
        },
      ],
    });
    expect(expectedNarrationWindows(composition)).toEqual([
      { sceneId: "a", startSeconds: 0.3, endSeconds: 3, role: "voiceover" },
    ]);
  });

  it("handles non-scene-anchored tracks, composition-end clamping and ignored roles", () => {
    const composition = narrationComposition({
      voice: [
        // Absolute 0.3 s + 3.7 s = 4.0 s (intentional trailing silence case).
        { id: "vo", assetId: "vo1", startSeconds: 0.3, durationMs: 3700 },
        // 10 s asset from 5 s would exceed the 6 s composition → clamped to 6 s.
        { id: "late", assetId: "late", startSeconds: 5, durationMs: 10_000 },
      ],
      music: { durationSeconds: 6 },
    });
    expect(expectedNarrationWindows(composition)).toEqual([
      { sceneId: null, startSeconds: 0.3, endSeconds: 4, role: "voiceover" },
      { sceneId: null, startSeconds: 5, endSeconds: 6, role: "voiceover" },
    ]);
    expect(expectedNarrationWindows(null)).toEqual([]);
  });
});

describe("RMS window analysis (pure)", () => {
  it("classifies 100 ms windows as audible above -45 dBFS", () => {
    const sampleRate = 16_000;
    const samples = sampleRate * 0.3;
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) {
      const t = i / sampleRate;
      // 0.0–0.1 s silent, 0.1–0.2 s 440 Hz tone at amplitude 0.25, 0.2–0.3 s silent.
      const value = t >= 0.1 && t < 0.2 ? 0.25 * Math.sin(2 * Math.PI * 440 * t) : 0;
      pcm.writeInt16LE(Math.round(value * 32767), i * 2);
    }
    const windows = computeRmsWindows(pcm, sampleRate);
    expect(windows).toHaveLength(3);
    expect(windows[0]).toMatchObject({ startSeconds: 0, endSeconds: 0.1, audible: false });
    expect(windows[1]).toMatchObject({ startSeconds: 0.1, endSeconds: 0.2, audible: true });
    expect(windows[2]).toMatchObject({ startSeconds: 0.2, endSeconds: 0.3, audible: false });
    expect(windows[0]?.rmsDb).toBe(-120);
    // A 0.25-amplitude sine has RMS 0.25/√2 ≈ -15.05 dBFS.
    expect(windows[1]?.rmsDb).toBeGreaterThan(-16);
    expect(windows[1]?.rmsDb).toBeLessThan(-14);
  });

  it("handles a partial final window and empty PCM", () => {
    const pcm = Buffer.alloc(1600 * 2 + 500 * 2);
    const windows = computeRmsWindows(pcm, 16_000);
    expect(windows).toHaveLength(2);
    expect(windows[1]?.endSeconds).toBeCloseTo(0.13125, 5);
    expect(computeRmsWindows(new Uint8Array(0))).toEqual([]);
  });
});

describe("audio probe failure shape (pure)", () => {
  it("returns ok:false with structured errors instead of throwing", () => {
    const composition = twoWindowNarration();
    const result = audioProbeFailure(new Error("boom"), composition);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ severity: "error", code: "audio_probe_failed" });
    expect(result.issues).toEqual(result.errors);
    expect(result.expectedNarrationWindows).toEqual(expectedNarrationWindows(composition));
    expect(result.audibleWindows).toEqual([]);
    expect(result.lastAudibleSeconds).toBeNull();
    expect(typeof result.probedAt).toBe("string");
  });

  it("reports an unreadable file as audio_probe_failed without throwing", async () => {
    const result = await validateAudioIntegrity("/tmp/definitely-missing-wave13-audio.mp4", {
      composition: null,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.map((issue) => issue.code)).toEqual(["audio_probe_failed"]);
    expect(result.issues).toEqual(result.errors);
  });
});

describe.skipIf(!hasFfmpeg)("audio integrity (real ffmpeg fixtures)", () => {
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "audio-integrity-test-"));
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("passes a healthy narration mix with intentional gap and trailing silence", async () => {
    const file = await makeVideo(dir, "healthy", {
      videoSeconds: 6,
      audioSeconds: 6,
      tones: [
        { startSeconds: 0.3, endSeconds: 2.2 },
        { startSeconds: 3.2, endSeconds: 5.2 },
      ],
    });
    const result = await validateAudioIntegrity(file, {
      composition: twoWindowNarration(),
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.issues).toEqual([]);
    expect(result.audioStreams).toBe(1);
    expect(result.videoStreams).toBe(1);
    expect(result.audioCodec).toBe("aac");
    expect(result.videoCodec).toBe("h264");
    expect(result.sampleRate).toBe(48_000);
    expect(result.channels).toBe(2);
    expect(result.audioDurationSeconds).toBeCloseTo(6, 1);
    expect(result.videoDurationSeconds).toBeCloseTo(6, 1);
    expect(result.formatDurationSeconds).toBeCloseTo(6, 1);
    expect(result.expectedNarrationWindows).toEqual([
      { sceneId: "a", startSeconds: 0.3, endSeconds: 2.2, role: "voiceover" },
      { sceneId: "b", startSeconds: 3.2, endSeconds: 5.2, role: "voiceover" },
    ]);
    expect(result.coverageRatio).toBe(1);
    expect(result.audibleWindows).toEqual([
      { startSeconds: 0.3, endSeconds: 2.2 },
      { startSeconds: 3.2, endSeconds: 5.2 },
    ]);
    expect(result.unexpectedSilentWindows).toEqual([]);
    expect(
      result.intentionalSilences.map((silence) => [
        silence.startSeconds,
        silence.endSeconds,
        silence.reason,
      ]),
    ).toEqual([
      [0, 0.3, "before_first_narration"],
      [2.2, 3.2, "between_narration_windows"],
      [5.2, 6, "after_last_narration"],
    ]);
    expect(result.lastAudibleSeconds).toBe(5.2);
    expect(result.speechRmsDb).not.toBeNull();
    expect(result.speechRmsDb!).toBeLessThan(-5);
    expect(result.speechRmsDb!).toBeGreaterThan(-25);
    expect(result.musicRmsDb).toBeNull();
    expect(typeof result.probedAt).toBe("string");
  }, 20_000);

  it("flags audio cut early in a longer video", async () => {
    const file = await makeVideo(dir, "cut-early", {
      videoSeconds: 6,
      audioSeconds: 2.5,
      tones: [{ startSeconds: 0.3, endSeconds: 2.2 }],
    });
    const result = await validateAudioIntegrity(file, {
      composition: twoWindowNarration(),
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });

    expect(result.ok).toBe(false);
    expect(result.audioDurationSeconds).toBeCloseTo(2.5, 1);
    expect(result.videoDurationSeconds).toBeCloseTo(6, 1);
    const codes = errorCodes(result);
    expect(codes).toContain("audio_ends_early");
    expect(codes).toContain("audio_truncated");
    expect(codes).toContain("narration_missing");
    expect(codes).toContain("narration_truncated");
    expect(result.coverageRatio).toBeLessThan(0.5);
    expect(result.audibleWindows).toEqual([{ startSeconds: 0.3, endSeconds: 2.2 }]);
    expect(
      result.unexpectedSilentWindows.some(
        (silence) => silence.startSeconds === 3.2 && silence.endSeconds === 5.2,
      ),
    ).toBe(true);
    expect(result.lastAudibleSeconds).toBe(2.2);
  }, 20_000);

  it("reports a missing audio stream when narration is expected", async () => {
    const file = await makeVideo(dir, "missing-audio", { videoSeconds: 6 });
    const result = await validateAudioIntegrity(file, {
      composition: twoWindowNarration(),
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });

    expect(result.ok).toBe(false);
    expect(result.audioStreams).toBe(0);
    expect(errorCodes(result)).toContain("audio_stream_missing");
    expect(result.errors.filter((issue) => issue.code === "narration_missing")).toHaveLength(2);
    expect(result.audibleWindows).toEqual([]);
    expect(result.intentionalSilences.some((silence) => silence.reason === "before_first_narration")).toBe(true);
    expect(result.lastAudibleSeconds).toBeNull();
    expect(result.speechRmsDb).toBeNull();
    expect(result.coverageRatio).toBe(0);

    // A composition with only music still expects an audio stream.
    const musicOnly = narrationComposition({
      voice: [],
      music: { durationSeconds: 6 },
    });
    const musicResult = await validateAudioIntegrity(file, {
      composition: musicOnly,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(musicResult.ok).toBe(false);
    expect(errorCodes(musicResult)).toContain("audio_stream_missing");
  }, 20_000);

  it("flags unexpected silence inside the second narration window", async () => {
    const file = await makeVideo(dir, "mid-silence", {
      videoSeconds: 6,
      audioSeconds: 6,
      tones: [
        { startSeconds: 0.3, endSeconds: 2.2 },
        { startSeconds: 3.2, endSeconds: 3.9 },
      ],
    });
    const result = await validateAudioIntegrity(file, {
      composition: twoWindowNarration(),
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });

    expect(result.ok).toBe(false);
    const codes = errorCodes(result);
    expect(codes).toContain("expected_narration_silent");
    expect(codes).toContain("unexpected_silence_gap");
    expect(codes).toContain("narration_truncated");
    expect(result.coverageRatio).toBeGreaterThan(0.6);
    expect(result.coverageRatio).toBeLessThan(0.7);
    const gap = result.unexpectedSilentWindows.find((silence) => silence.startSeconds >= 3.2);
    expect(gap).toBeDefined();
    expect(gap?.startSeconds).toBeCloseTo(3.9, 1);
    expect(gap?.endSeconds).toBeCloseTo(5.2, 1);
    expect(gap?.reason).toMatch(/Silence/);
    expect(result.lastAudibleSeconds).toBe(3.9);
    // The gap inside the narration window is not mislabeled as intentional.
    expect(
      result.intentionalSilences.some(
        (silence) => silence.startSeconds < 5.2 && silence.endSeconds > 3.9,
      ),
    ).toBe(false);
  }, 20_000);

  it("treats trailing silence after the last narration end as intentional", async () => {
    // Narration ends at 4.0 s; the video continues silently to 6 s.
    const composition = narrationComposition({
      voice: [{ id: "vo", assetId: "vo1", startSeconds: 0.3, durationMs: 3700 }],
    });
    const padded = await makeVideo(dir, "trailing-padded", {
      videoSeconds: 6,
      audioSeconds: 6,
      tones: [{ startSeconds: 0.3, endSeconds: 4.0 }],
    });
    const paddedResult = await validateAudioIntegrity(padded, {
      composition,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(paddedResult.ok).toBe(true);
    expect(paddedResult.errors).toEqual([]);
    expect(paddedResult.expectedNarrationWindows).toEqual([
      { sceneId: null, startSeconds: 0.3, endSeconds: 4, role: "voiceover" },
    ]);
    expect(paddedResult.lastAudibleSeconds).toBe(4);
    expect(paddedResult.unexpectedSilentWindows).toEqual([]);
    expect(paddedResult.intentionalSilences).toContainEqual({
      startSeconds: 4,
      endSeconds: 6,
      reason: "after_last_narration",
    });

    // The audio stream itself may end at 4 s while the video runs to 6 s.
    const cut = await makeVideo(dir, "trailing-cut", {
      videoSeconds: 6,
      audioSeconds: 4,
      tones: [{ startSeconds: 0.3, endSeconds: 4.0 }],
    });
    const cutResult = await validateAudioIntegrity(cut, {
      composition,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(cutResult.ok).toBe(true);
    expect(cutResult.errors).toEqual([]);
    expect(warningCodes(cutResult)).toContain("audio_duration_mismatch");
    expect(cutResult.intentionalSilences).toContainEqual({
      startSeconds: 4,
      endSeconds: 6,
      reason: "after_last_narration",
    });
  }, 20_000);

  it("warns but passes on a consistent mono/16 kHz mismatch", async () => {
    const file = await makeVideo(dir, "mono16", {
      videoSeconds: 6,
      audioSeconds: 6,
      sampleRate: 16_000,
      channels: 1,
      tones: [
        { startSeconds: 0.3, endSeconds: 2.2 },
        { startSeconds: 3.2, endSeconds: 5.2 },
      ],
    });
    const result = await validateAudioIntegrity(file, {
      composition: twoWindowNarration(),
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.sampleRate).toBe(16_000);
    expect(result.channels).toBe(1);
    expect(warningCodes(result)).toEqual(["audio_format_unexpected"]);
    expect(result.coverageRatio).toBe(1);
  }, 20_000);

  it("passes a silent video when no audio is expected", async () => {
    const file = await makeVideo(dir, "no-audio-expected", { videoSeconds: 6 });
    const empty = narrationComposition({ voice: [] });
    const withComposition = await validateAudioIntegrity(file, {
      composition: empty,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(withComposition.ok).toBe(true);
    expect(withComposition.errors).toEqual([]);
    expect(withComposition.audioStreams).toBe(0);
    expect(warningCodes(withComposition)).toEqual(["audio_stream_missing"]);
    expect(withComposition.expectedNarrationWindows).toEqual([]);
    expect(withComposition.coverageRatio).toBe(1);
    expect(withComposition.intentionalSilences).toEqual([
      { startSeconds: 0, endSeconds: 6, reason: "no_narration_expected" },
    ]);

    const withoutComposition = await validateAudioIntegrity(file, {
      composition: null,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(withoutComposition.ok).toBe(true);
    expect(withoutComposition.errors).toEqual([]);
    expect(withoutComposition.warnings.map((issue) => issue.code)).toEqual([
      "audio_stream_missing",
    ]);
  }, 20_000);

  it("warns when music is louder than narration and errors when it dominates", async () => {
    const composition = narrationComposition({
      voice: [
        { id: "vo1", assetId: "vo1", sceneId: "a", startSeconds: 0.3, durationMs: 1900 },
        { id: "vo2", assetId: "vo2", sceneId: "b", startSeconds: 0.2, durationMs: 2000 },
      ],
      music: { durationSeconds: 6 },
    });
    const narrationTones: ToneWindow[] = [
      { startSeconds: 0.3, endSeconds: 2.2, amplitude: 0.25 },
      { startSeconds: 3.2, endSeconds: 5.2, amplitude: 0.25 },
    ];
    // Music at amplitude 0.5 outside narration → ~6 dB louder than narration.
    const warningFile = await makeVideo(dir, "music-warn", {
      videoSeconds: 6,
      audioSeconds: 6,
      tones: [
        ...narrationTones,
        { startSeconds: 0, endSeconds: 0.3, amplitude: 0.5 },
        { startSeconds: 2.2, endSeconds: 3.2, amplitude: 0.5 },
        { startSeconds: 5.2, endSeconds: 6, amplitude: 0.5 },
      ],
    });
    const warningResult = await validateAudioIntegrity(warningFile, {
      composition,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(warningResult.ok).toBe(true);
    expect(warningResult.errors).toEqual([]);
    expect(warningCodes(warningResult)).toContain("music_overpowers_narration");
    expect(warningResult.speechRmsDb).not.toBeNull();
    expect(warningResult.musicRmsDb).not.toBeNull();
    expect(warningResult.musicRmsDb!).toBeGreaterThan(warningResult.speechRmsDb! + 3);
    expect(warningResult.musicRmsDb!).toBeLessThan(warningResult.speechRmsDb! + 10);

    // Music at amplitude 0.9 → ~11 dB louder than narration → error.
    const errorFile = await makeVideo(dir, "music-error", {
      videoSeconds: 6,
      audioSeconds: 6,
      tones: [
        ...narrationTones,
        { startSeconds: 0, endSeconds: 0.3, amplitude: 0.9 },
        { startSeconds: 2.2, endSeconds: 3.2, amplitude: 0.9 },
        { startSeconds: 5.2, endSeconds: 6, amplitude: 0.9 },
      ],
    });
    const errorResult = await validateAudioIntegrity(errorFile, {
      composition,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(errorResult.ok).toBe(false);
    expect(errorCodes(errorResult)).toContain("music_overpowers_narration");
    expect(
      errorResult.errors.find((issue) => issue.code === "music_overpowers_narration")?.severity,
    ).toBe("error");
  }, 20_000);

  it("warns when narration levels vary by more than 20 dB across windows", async () => {
    const file = await makeVideo(dir, "level-spread", {
      videoSeconds: 6,
      audioSeconds: 6,
      tones: [
        { startSeconds: 0.3, endSeconds: 2.2, amplitude: 0.5 },
        { startSeconds: 3.2, endSeconds: 5.2, amplitude: 0.02 },
      ],
    });
    const result = await validateAudioIntegrity(file, {
      composition: twoWindowNarration(),
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(warningCodes(result)).toContain("narration_level_inconsistent");
    expect(result.coverageRatio).toBe(1);
  }, 20_000);

  it("uses overlapping subtitle cues as supporting evidence for the narration end", async () => {
    const file = await makeVideo(dir, "subtitle-support", {
      videoSeconds: 6,
      audioSeconds: 6,
      tones: [{ startSeconds: 0.3, endSeconds: 2.2 }],
    });
    const voice = [{ id: "vo1", assetId: "vo1" as const, sceneId: "a", startSeconds: 0.3, durationMs: 1900 }];

    // Caption ends with the voice asset window → no truncation.
    const matching = narrationComposition({
      voice,
      subtitles: [{ startSeconds: 0.3, endSeconds: 2.2, text: "hello there" }],
    });
    const matchingResult = await validateAudioIntegrity(file, {
      composition: matching,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(matchingResult.ok).toBe(true);
    expect(matchingResult.errors).toEqual([]);

    // Caption runs to 3.0 s while the audio is only audible until 2.2 s:
    // the subtitle cue is evidence that narration was expected to continue.
    const extended = narrationComposition({
      voice,
      subtitles: [{ startSeconds: 0.3, endSeconds: 3.0, text: "hello there, welcome" }],
    });
    const extendedResult = await validateAudioIntegrity(file, {
      composition: extended,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(extendedResult.ok).toBe(false);
    const truncated = extendedResult.errors.find((issue) => issue.code === "narration_truncated");
    expect(truncated).toBeDefined();
    expect(truncated?.detail).toMatchObject({
      lastAudibleSeconds: 2.2,
      lastExpectedNarrationEndSeconds: 2.2,
      expectedNarrationEndSeconds: 3,
    });
  }, 20_000);
});
