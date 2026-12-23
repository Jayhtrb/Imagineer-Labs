import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  getCompositionDuration,
  getSceneSpans,
  type AudioRole,
  type Composition,
} from "@imagineer/video-core";

/**
 * Final-MP4 audio integrity validation for the render worker.
 *
 * The worker renders video and (optionally) mixes audio, then probes the final
 * MP4. This module answers the delivery-QA question "does the final file
 * actually carry the narration the composition asked for?" by inspecting the
 * real audio stream: stream metadata, duration alignment, per-narration-window
 * audibility and RMS level, unexpected silence gaps, truncation, and a rough
 * narration/music balance. Findings are recorded in `render_jobs.media_probe`
 * as `audioIntegrity`; the QA gate decides what to reject.
 *
 * Design notes:
 *  - Expected narration comes from the composition's voiceover/dialogue audio
 *    tracks (the exact windows the renderer tries to mix). Subtitle cues that
 *    overlap those windows are used as supporting evidence for the narration
 *    end; they never create narration expectations on their own (a silent
 *    caption-driven video must not be flagged as missing audio).
 *  - Loudness is measured on 100 ms RMS windows of mono 16 kHz s16le PCM
 *    decoded from the final file. A window is "audible" above -45 dBFS.
 *  - Silence inside a narration window is unexpected; silence before the
 *    first window, between windows (scene padding) or after the last expected
 *    window is intentional and merely recorded.
 */

export const AUDIO_RMS_WINDOW_SECONDS = 0.1;
export const AUDIO_SILENCE_RMS_DBFS = -45;
/** A silent run at least this long inside an expected narration window is a gap. */
export const AUDIO_MIN_GAP_SECONDS = 1.2;
/** A narration window needs at least this share of audible time. */
export const AUDIO_MIN_COVERAGE = 0.5;
/** Audio must reach within this many seconds of the last expected narration end. */
export const AUDIO_END_EARLY_TOLERANCE_SECONDS = 0.5;
/** Audio ending further than this before the video is flagged when narration is cut. */
export const AUDIO_VIDEO_DURATION_TOLERANCE_SECONDS = 1.0;
/** Last audible audio must reach within this many seconds of the narration end. */
export const AUDIO_TRUNCATION_TOLERANCE_SECONDS = 0.6;
export const AUDIO_MUSIC_OVER_NARRATION_WARN_DB = 3;
export const AUDIO_MUSIC_OVER_NARRATION_ERROR_DB = 10;
export const AUDIO_NARRATION_SPREAD_WARN_DB = 20;
export const AUDIO_EXPECTED_SAMPLE_RATE = 48_000;
export const AUDIO_EXPECTED_CHANNELS = 2;
export const AUDIO_PCM_SAMPLE_RATE = 16_000;
/** Reported dBFS floor for digital silence (kept finite for JSON storage). */
export const AUDIO_DB_FLOOR = -120;

export interface AudioIntegrityIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

export interface AudioTimeWindow {
  startSeconds: number;
  endSeconds: number;
}

export interface ExpectedNarrationWindow {
  sceneId?: string | null;
  startSeconds: number;
  endSeconds: number;
  role?: string;
}

export interface UnexpectedSilentWindow {
  startSeconds: number;
  endSeconds: number;
  reason: string;
}

export interface IntentionalSilence {
  startSeconds: number;
  endSeconds: number;
  reason: string;
}

export interface AudioIntegrityResult {
  ok: boolean;
  errors: AudioIntegrityIssue[];
  warnings: AudioIntegrityIssue[];
  audioStreams: number;
  videoStreams: number;
  audioCodec: string | null;
  videoCodec: string | null;
  sampleRate: number | null;
  channels: number | null;
  audioDurationSeconds: number;
  videoDurationSeconds: number;
  formatDurationSeconds: number;
  coverageRatio: number;
  expectedNarrationWindows: ExpectedNarrationWindow[];
  audibleWindows: AudioTimeWindow[];
  unexpectedSilentWindows: UnexpectedSilentWindow[];
  intentionalSilences: IntentionalSilence[];
  lastAudibleSeconds: number | null;
  speechRmsDb: number | null;
  musicRmsDb: number | null;
  issues: AudioIntegrityIssue[];
  probedAt: string;
}

export interface AudioIntegrityOptions {
  composition?: Composition | null;
  ffmpegPath?: string;
  ffprobePath?: string;
  signal?: AbortSignal;
}

const SPEECH_ROLES: readonly AudioRole[] = ["voiceover", "dialogue"];
const MIN_REPORTED_SILENCE_SECONDS = 0.05;
const PCM_BUFFER_LIMIT_BYTES = 256 * 1024 * 1024;
const FFPROBE_BUFFER_LIMIT_BYTES = 16 * 1024 * 1024;

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function round3(value: number): number {
  return round(value, 3);
}

function fmt(seconds: number): string {
  return `${seconds.toFixed(2)}s`;
}

function resolveFfmpegPath(configured?: string): string {
  return configured?.trim() || process.env.FFMPEG_PATH?.trim() || "ffmpeg";
}

function resolveFfprobePath(configured: string | undefined, ffmpegPath: string): string {
  const explicit = configured?.trim() || process.env.FFPROBE_PATH?.trim();
  if (explicit) return explicit;
  if (ffmpegPath.includes("/") || ffmpegPath.includes("\\")) {
    const sibling = join(
      dirname(ffmpegPath),
      process.platform === "win32" ? "ffprobe.exe" : "ffprobe",
    );
    if (existsSync(sibling)) return sibling;
  }
  return "ffprobe";
}

/** Runs a binary without a shell and captures stdout as a Buffer. */
function runCapture(
  binary: string,
  args: string[],
  options: { signal?: AbortSignal; maxBytes: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error("Audio integrity probe canceled."));
      return;
    }
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let total = 0;
    let stderr = "";
    let settled = false;

    const cleanup = () => options.signal?.removeEventListener("abort", onAbort);
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill("SIGKILL");
      reject(error);
    };
    const onAbort = () => fail(new Error("Audio integrity probe canceled."));
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > options.maxBytes) {
        fail(new Error(`${binary} output exceeded ${options.maxBytes} bytes.`));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on("error", (error) => fail(new Error(`Could not start ${binary}: ${error.message}`)));
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code !== 0) {
        reject(
          new Error(
            `${binary} exited with code ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`,
          ),
        );
        return;
      }
      resolve(Buffer.concat(chunks));
    });
  });
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  sample_rate?: string | number;
  channels?: number;
  duration?: string;
  start_time?: string;
}

interface FfprobeJson {
  streams?: FfprobeStream[];
  format?: { duration?: string };
}

function positiveNumber(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function streamEndSeconds(stream: FfprobeStream): number | null {
  const duration = positiveNumber(stream.duration);
  if (duration === null) return null;
  const start = positiveNumber(stream.start_time) ?? 0;
  return start + duration;
}

function parseSampleRate(stream: FfprobeStream): number | null {
  const value = positiveNumber(stream.sample_rate);
  return value === null ? null : Math.round(value);
}

function parseChannels(stream: FfprobeStream): number | null {
  return typeof stream.channels === "number" && stream.channels > 0 ? stream.channels : null;
}

interface RmsWindow {
  startSeconds: number;
  endSeconds: number;
  rmsDb: number;
  audible: boolean;
}

/** Splits mono s16le PCM into fixed 100 ms windows with RMS dBFS. */
export function computeRmsWindows(
  pcm: Uint8Array,
  sampleRate = AUDIO_PCM_SAMPLE_RATE,
  windowSeconds = AUDIO_RMS_WINDOW_SECONDS,
): RmsWindow[] {
  const samplesPerWindow = Math.max(1, Math.round(sampleRate * windowSeconds));
  const totalSamples = Math.floor(pcm.byteLength / 2);
  const view = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const windows: RmsWindow[] = [];
  for (let start = 0; start < totalSamples; start += samplesPerWindow) {
    const end = Math.min(totalSamples, start + samplesPerWindow);
    let sumSquares = 0;
    for (let i = start; i < end; i++) {
      const sample = view.readInt16LE(i * 2) / 32768;
      sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / Math.max(1, end - start));
    const rmsDb = rms > 0 ? 20 * Math.log10(rms) : AUDIO_DB_FLOOR;
    windows.push({
      startSeconds: start / sampleRate,
      endSeconds: end / sampleRate,
      rmsDb,
      audible: rmsDb > AUDIO_SILENCE_RMS_DBFS,
    });
  }
  return windows;
}

function mergeWindows(windows: AudioTimeWindow[]): AudioTimeWindow[] {
  const sorted = windows
    .filter((window) => window.endSeconds > window.startSeconds + 1e-6)
    .slice()
    .sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
  const merged: AudioTimeWindow[] = [];
  for (const window of sorted) {
    const last = merged.at(-1);
    if (last && window.startSeconds <= last.endSeconds + 1e-6) {
      last.endSeconds = Math.max(last.endSeconds, window.endSeconds);
    } else {
      merged.push({ startSeconds: window.startSeconds, endSeconds: window.endSeconds });
    }
  }
  return merged;
}

function overlapSeconds(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function intersectWindows(windows: AudioTimeWindow[], clip: AudioTimeWindow): AudioTimeWindow[] {
  return windows
    .map((window) => ({
      startSeconds: Math.max(window.startSeconds, clip.startSeconds),
      endSeconds: Math.min(window.endSeconds, clip.endSeconds),
    }))
    .filter((window) => window.endSeconds > window.startSeconds + 1e-6);
}

/** Subtracts `cuts` from `base`, splitting spans as needed. */
function subtractWindows(base: AudioTimeWindow[], cuts: AudioTimeWindow[]): AudioTimeWindow[] {
  let result = base.map((window) => ({ ...window }));
  for (const cut of cuts) {
    const next: AudioTimeWindow[] = [];
    for (const window of result) {
      if (cut.endSeconds <= window.startSeconds || cut.startSeconds >= window.endSeconds) {
        next.push(window);
        continue;
      }
      if (cut.startSeconds > window.startSeconds) {
        next.push({ startSeconds: window.startSeconds, endSeconds: cut.startSeconds });
      }
      if (cut.endSeconds < window.endSeconds) {
        next.push({ startSeconds: cut.endSeconds, endSeconds: window.endSeconds });
      }
    }
    result = next;
  }
  return result.filter((window) => window.endSeconds - window.startSeconds > 1e-6);
}

/** RMS dBFS across a set of time ranges of the decoded PCM (null when empty). */
function rmsDbForRanges(pcm: Buffer, ranges: AudioTimeWindow[]): number | null {
  const sampleRate = AUDIO_PCM_SAMPLE_RATE;
  const totalSamples = Math.floor(pcm.length / 2);
  let sumSquares = 0;
  let count = 0;
  for (const range of ranges) {
    const start = Math.max(0, Math.round(range.startSeconds * sampleRate));
    const end = Math.min(totalSamples, Math.round(range.endSeconds * sampleRate));
    for (let i = start; i < end; i++) {
      const sample = pcm.readInt16LE(i * 2) / 32768;
      sumSquares += sample * sample;
      count += 1;
    }
  }
  if (count === 0) return null;
  const rms = Math.sqrt(sumSquares / count);
  return rms > 0 ? 20 * Math.log10(rms) : AUDIO_DB_FLOOR;
}

/**
 * Expected narration windows (voiceover/dialogue) in composition seconds.
 *
 * Scene-anchored tracks start at sceneStart + startFrame; other tracks start at
 * startFrame. The window ends at the scene end (or composition end), the
 * track's explicit durationInFrames, or the asset's effective duration
 * (voice durationMs / synth durationSeconds minus trimStartSeconds), whichever
 * comes first; when the asset duration is unknown the scene window (or
 * composition end) is used. Subtitle cues are supporting evidence only.
 */
export function expectedNarrationWindows(
  composition: Composition | null | undefined,
): ExpectedNarrationWindow[] {
  if (!composition) return [];
  const fps = composition.fps;
  const totalFrames = getCompositionDuration(composition);
  if (totalFrames <= 0) return [];
  const spans = getSceneSpans(composition);
  const sceneById = new Map(spans.map((span) => [span.scene.id, span]));
  const windows: ExpectedNarrationWindow[] = [];

  for (const track of composition.audio) {
    if (!SPEECH_ROLES.includes(track.role)) continue;
    const scene = track.sceneId ? sceneById.get(track.sceneId) : undefined;
    const boundaryEndFrame = scene ? scene.end : totalFrames;
    const startFrame = (scene ? scene.start : 0) + track.startFrame;
    const asset = composition.assets[track.assetId];

    let assetFrames: number | undefined;
    if (asset?.kind === "voice") assetFrames = Math.ceil((asset.durationMs / 1000) * fps);
    else if (asset?.kind === "synth") assetFrames = Math.ceil(asset.durationSeconds * fps);
    const trimmedFrames =
      assetFrames === undefined
        ? undefined
        : Math.max(0, assetFrames - Math.round(track.trimStartSeconds * fps));
    // Explicit durationInFrames can only shorten the track; the audio source
    // itself still runs out at the asset's (trimmed) natural length.
    const lengthFrames =
      trimmedFrames === undefined
        ? track.durationInFrames
        : Math.min(track.durationInFrames ?? trimmedFrames, trimmedFrames);

    const clampedStart = Math.max(0, Math.min(startFrame, totalFrames));
    const wantedEnd = lengthFrames === undefined ? boundaryEndFrame : startFrame + lengthFrames;
    const clampedEnd = Math.max(clampedStart, Math.min(wantedEnd, boundaryEndFrame, totalFrames));
    if (clampedEnd <= clampedStart) continue;
    windows.push({
      sceneId: track.sceneId ?? null,
      startSeconds: round3(clampedStart / fps),
      endSeconds: round3(clampedEnd / fps),
      role: track.role,
    });
  }
  return windows.sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
}

/** Structured result recorded when the audio probe itself could not run. */
export function audioProbeFailure(
  error: unknown,
  composition?: Composition | null,
): AudioIntegrityResult {
  const message = error instanceof Error ? error.message : String(error);
  const issue: AudioIntegrityIssue = {
    severity: "error",
    code: "audio_probe_failed",
    message: `Audio integrity probe failed: ${message}`.slice(0, 1200),
    detail: { error: message.slice(0, 500) },
  };
  return {
    ok: false,
    errors: [issue],
    warnings: [],
    audioStreams: 0,
    videoStreams: 0,
    audioCodec: null,
    videoCodec: null,
    sampleRate: null,
    channels: null,
    audioDurationSeconds: 0,
    videoDurationSeconds: 0,
    formatDurationSeconds: 0,
    coverageRatio: 0,
    expectedNarrationWindows: expectedNarrationWindows(composition ?? null),
    audibleWindows: [],
    unexpectedSilentWindows: [],
    intentionalSilences: [],
    lastAudibleSeconds: null,
    speechRmsDb: null,
    musicRmsDb: null,
    issues: [issue],
    probedAt: new Date().toISOString(),
  };
}

/**
 * Validates the audio track of a final rendered MP4 against the composition.
 * Never throws for probe/ffmpeg failures — they become `audio_probe_failed`
 * with `ok: false`; the caller records the result rather than failing the job.
 */
export async function validateAudioIntegrity(
  file: string,
  options: AudioIntegrityOptions = {},
): Promise<AudioIntegrityResult> {
  const composition = options.composition ?? null;
  const expected = expectedNarrationWindows(composition);
  const ffmpegPath = resolveFfmpegPath(options.ffmpegPath);
  const ffprobePath = resolveFfprobePath(options.ffprobePath, ffmpegPath);
  const signal = options.signal;

  try {
    const probeJson = await runCapture(
      ffprobePath,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      { signal, maxBytes: FFPROBE_BUFFER_LIMIT_BYTES },
    );
    const parsed = JSON.parse(probeJson.toString()) as FfprobeJson;
    const streams = parsed.streams ?? [];
    const videoStreams = streams.filter((stream) => stream.codec_type === "video");
    const audioStreamList = streams.filter((stream) => stream.codec_type === "audio");
    const firstVideo = videoStreams[0];
    const firstAudio = audioStreamList[0];

    const formatDurationSeconds = positiveNumber(parsed.format?.duration) ?? 0;
    const audioStreamEnd = Math.max(
      0,
      ...audioStreamList.map((stream) => streamEndSeconds(stream) ?? 0),
    );
    const videoStreamEnd = Math.max(
      0,
      ...videoStreams.map((stream) => streamEndSeconds(stream) ?? 0),
    );
    let videoDurationSeconds = videoStreamEnd > 0 ? videoStreamEnd : formatDurationSeconds;
    let audioDurationSeconds = audioStreamEnd;
    if (videoDurationSeconds <= 0) videoDurationSeconds = audioStreamEnd;

    const audioStreams = audioStreamList.length;
    const audioCodec = firstAudio?.codec_name ?? null;
    const videoCodec = firstVideo?.codec_name ?? null;
    const sampleRate = firstAudio ? parseSampleRate(firstAudio) : null;
    const channels = firstAudio ? parseChannels(firstAudio) : null;

    const errors: AudioIntegrityIssue[] = [];
    const warnings: AudioIntegrityIssue[] = [];
    const expectedAudio = (composition?.audio.length ?? 0) > 0 || expected.length > 0;

    // ── Stream presence ──────────────────────────────────────────────────
    if (audioStreams < 1) {
      const missing: AudioIntegrityIssue = {
        severity: expectedAudio ? "error" : "warning",
        code: "audio_stream_missing",
        message: expectedAudio
          ? "The final MP4 has no audio stream, but the composition expects audio."
          : "The final MP4 has no audio stream and no audio was expected.",
        detail: {
          expectedAudio,
          expectedNarrationWindows: expected.length,
          compositionAudioTracks: composition?.audio.length ?? 0,
        },
      };
      if (expectedAudio) errors.push(missing);
      else warnings.push(missing);
    }

    // ── Stream metadata consistency / expected format ───────────────────
    if (audioStreams > 1) {
      const descriptors = audioStreamList.map((stream) => ({
        codec: stream.codec_name ?? null,
        sampleRate: parseSampleRate(stream),
        channels: parseChannels(stream),
      }));
      const distinct = new Set(
        descriptors.map((descriptor) => `${descriptor.sampleRate}/${descriptor.channels}`),
      );
      if (distinct.size > 1) {
        errors.push({
          severity: "error",
          code: "audio_stream_metadata_mismatch",
          message: `Audio streams disagree on sample rate/channels (${[...distinct].join(", ")}).`,
          detail: { streams: descriptors },
        });
      }
    }
    if (
      audioStreams >= 1 &&
      (sampleRate !== null || channels !== null) &&
      (sampleRate !== AUDIO_EXPECTED_SAMPLE_RATE || channels !== AUDIO_EXPECTED_CHANNELS)
    ) {
      warnings.push({
        severity: "warning",
        code: "audio_format_unexpected",
        message: `Audio is ${sampleRate ?? "unknown"} Hz / ${channels ?? "unknown"} channel(s); expected ${AUDIO_EXPECTED_SAMPLE_RATE} Hz stereo.`,
        detail: {
          sampleRate,
          channels,
          expectedSampleRate: AUDIO_EXPECTED_SAMPLE_RATE,
          expectedChannels: AUDIO_EXPECTED_CHANNELS,
        },
      });
    }

    // ── Decode audio to mono 16 kHz PCM ──────────────────────────────────
    let pcm: Buffer | null = null;
    if (audioStreams > 0) {
      pcm = await runCapture(
        ffmpegPath,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          file,
          "-map",
          "0:a:0",
          "-vn",
          "-sn",
          "-dn",
          "-ac",
          "1",
          "-ar",
          String(AUDIO_PCM_SAMPLE_RATE),
          "-f",
          "s16le",
          "pipe:1",
        ],
        { signal, maxBytes: PCM_BUFFER_LIMIT_BYTES },
      );
      if (pcm.length < 2) {
        pcm = null;
        errors.push({
          severity: "error",
          code: "audio_probe_failed",
          message: "The audio stream decoded to zero samples; audio content could not be analyzed.",
          detail: { audioStreams, audioCodec },
        });
      }
    }

    const pcmDuration = pcm ? Math.floor(pcm.length / 2) / AUDIO_PCM_SAMPLE_RATE : 0;
    if (pcm && pcmDuration > audioDurationSeconds) audioDurationSeconds = pcmDuration;

    const audioEnd = Math.max(audioDurationSeconds, pcmDuration);
    const videoEnd = videoDurationSeconds;
    const windows = pcm ? computeRmsWindows(pcm) : [];
    const audibleMerged = mergeWindows(
      windows
        .filter((window) => window.audible)
        .map((window) => ({ startSeconds: window.startSeconds, endSeconds: window.endSeconds })),
    );
    const silentMerged = mergeWindows(
      windows
        .filter((window) => !window.audible)
        .map((window) => ({ startSeconds: window.startSeconds, endSeconds: window.endSeconds })),
    );
    const lastAudibleSeconds =
      audibleMerged.length > 0 ? round3(audibleMerged[audibleMerged.length - 1]!.endSeconds) : null;

    const expectedMerged = mergeWindows(
      expected.map((window) => ({
        startSeconds: window.startSeconds,
        endSeconds: window.endSeconds,
      })),
    );
    const totalExpected = expectedMerged.reduce(
      (sum, window) => sum + (window.endSeconds - window.startSeconds),
      0,
    );
    const lastExpectedEnd =
      expected.length > 0 ? Math.max(...expected.map((window) => window.endSeconds)) : 0;
    const firstExpectedStart =
      expected.length > 0 ? Math.min(...expected.map((window) => window.startSeconds)) : 0;

    // ── Duration alignment ───────────────────────────────────────────────
    if (audioStreams > 0) {
      const audioShortOfNarration =
        expected.length > 0 && audioEnd < lastExpectedEnd - AUDIO_END_EARLY_TOLERANCE_SECONDS;
      if (audioShortOfNarration) {
        errors.push({
          severity: "error",
          code: "audio_ends_early",
          message: `Audio ends at ${fmt(audioEnd)} but the last expected narration window ends at ${fmt(lastExpectedEnd)}.`,
          detail: {
            audioDurationSeconds: round3(audioEnd),
            lastExpectedNarrationEndSeconds: lastExpectedEnd,
            videoDurationSeconds: round3(videoEnd),
          },
        });
      }
      const cutAgainstVideo =
        expected.length > 0 &&
        audioEnd < videoEnd - AUDIO_VIDEO_DURATION_TOLERANCE_SECONDS &&
        lastExpectedEnd > audioEnd + AUDIO_END_EARLY_TOLERANCE_SECONDS;
      if (cutAgainstVideo) {
        errors.push({
          severity: "error",
          code: "audio_truncated",
          message: `Audio ends ${fmt(videoEnd - audioEnd)} before the video while narration is expected until ${fmt(lastExpectedEnd)}.`,
          detail: {
            audioDurationSeconds: round3(audioEnd),
            videoDurationSeconds: round3(videoEnd),
            lastExpectedNarrationEndSeconds: lastExpectedEnd,
          },
        });
      }
      if (
        !audioShortOfNarration &&
        !cutAgainstVideo &&
        Math.abs(audioEnd - videoEnd) > AUDIO_VIDEO_DURATION_TOLERANCE_SECONDS
      ) {
        warnings.push({
          severity: "warning",
          code: "audio_duration_mismatch",
          message:
            audioEnd < videoEnd
              ? `Audio ends ${fmt(videoEnd - audioEnd)} before the video; no narration is expected in that span (intentional trailing silence).`
              : `Audio extends ${fmt(audioEnd - videoEnd)} beyond the video.`,
          detail: {
            audioDurationSeconds: round3(audioEnd),
            videoDurationSeconds: round3(videoEnd),
          },
        });
      }
    }

    const unexpectedSilentWindows: UnexpectedSilentWindow[] = [];
    const windowLevels: number[] = [];
    let audibleInExpected = 0;

    // ── Per-narration-window coverage and gaps ───────────────────────────
    for (const window of expected) {
      const duration = window.endSeconds - window.startSeconds;
      if (duration <= 0) continue;
      const label = `${window.role ?? "narration"} window ${fmt(window.startSeconds)}–${fmt(window.endSeconds)}${window.sceneId ? ` (scene ${window.sceneId})` : ""}`;
      const subtitleCues =
        composition?.subtitles.filter((cue) => {
          const cueStart = cue.startFrame / composition.fps;
          const cueEnd = cue.endFrame / composition.fps;
          return cueStart < window.endSeconds && cueEnd > window.startSeconds;
        }) ?? [];
      const subtitleNote =
        subtitleCues.length > 0
          ? ` ${subtitleCues.length} subtitle cue(s) overlap this window.`
          : "";

      const audibleOverlap = windows.reduce(
        (sum, rmsWindow) =>
          sum +
          (rmsWindow.audible
            ? overlapSeconds(
                rmsWindow.startSeconds,
                rmsWindow.endSeconds,
                window.startSeconds,
                window.endSeconds,
              )
            : 0),
        0,
      );
      audibleInExpected += audibleOverlap;
      const audibleRatio = Math.min(1, audibleOverlap / duration);
      const windowRmsDb = pcm
        ? rmsDbForRanges(pcm, [
            { startSeconds: window.startSeconds, endSeconds: window.endSeconds },
          ])
        : null;

      const beyondAudioStart = Math.max(window.startSeconds, audioEnd);
      const hasOverrun = window.endSeconds > beyondAudioStart + 0.01;
      // A small shortfall within the end-early/trailing tolerance is not a
      // finding; only surface an overrun that explains an actual failure.
      const overrunIsSignificant =
        hasOverrun &&
        (audibleOverlap <= 0.001 ||
          audibleOverlap / duration < AUDIO_MIN_COVERAGE ||
          audioEnd < lastExpectedEnd - AUDIO_END_EARLY_TOLERANCE_SECONDS);
      const silentInsideWindow = mergeWindows(
        intersectWindows(silentMerged, {
          startSeconds: window.startSeconds,
          endSeconds: Math.min(window.endSeconds, audioEnd),
        }),
      );

      const failureDetail: Record<string, unknown> = {
        window: {
          sceneId: window.sceneId ?? null,
          role: window.role ?? null,
          startSeconds: window.startSeconds,
          endSeconds: window.endSeconds,
        },
        audibleRatio: round3(audibleRatio),
        windowRmsDb: windowRmsDb === null ? null : round(windowRmsDb, 1),
        audioDurationSeconds: round3(audioEnd),
        subtitleCues: subtitleCues.length,
      };

      const mostlySilent = audibleOverlap <= 0.001;
      if (mostlySilent) {
        errors.push({
          severity: "error",
          code: "narration_missing",
          message: `No audible narration in expected ${label}: the audio is silent or ends before it.${subtitleNote}`,
          detail: failureDetail,
        });
      } else if (
        audibleRatio < AUDIO_MIN_COVERAGE ||
        windowRmsDb === null ||
        windowRmsDb <= AUDIO_SILENCE_RMS_DBFS
      ) {
        errors.push({
          severity: "error",
          code: "expected_narration_silent",
          message: `Expected ${label} is mostly silent (audible ${(audibleRatio * 100).toFixed(0)}%${windowRmsDb === null ? "" : `, RMS ${windowRmsDb.toFixed(1)} dBFS`}).${subtitleNote}`,
          detail: failureDetail,
        });
      }

      let unexpectedForWindow = 0;
      for (const gap of silentInsideWindow) {
        const gapDuration = gap.endSeconds - gap.startSeconds;
        if (gapDuration >= AUDIO_MIN_GAP_SECONDS) {
          unexpectedForWindow += 1;
          unexpectedSilentWindows.push({
            startSeconds: round3(gap.startSeconds),
            endSeconds: round3(gap.endSeconds),
            reason: `Silence for ${fmt(gapDuration)} inside expected ${label}.`,
          });
          errors.push({
            severity: "error",
            code: "unexpected_silence_gap",
            message: `Unexpected silence of ${fmt(gapDuration)} inside expected ${label} (${fmt(gap.startSeconds)}–${fmt(gap.endSeconds)}).${subtitleNote}`,
            detail: {
              startSeconds: round3(gap.startSeconds),
              endSeconds: round3(gap.endSeconds),
              durationSeconds: round3(gapDuration),
              window: failureDetail.window,
              audibleRatio: round3(audibleRatio),
            },
          });
        }
      }
      if (overrunIsSignificant) {
        unexpectedForWindow += 1;
        unexpectedSilentWindows.push({
          startSeconds: round3(beyondAudioStart),
          endSeconds: round3(window.endSeconds),
          reason:
            audioStreams === 0
              ? `No audio stream; narration expected in ${label}.`
              : `Audio ends at ${fmt(audioEnd)} before expected ${label} ends at ${fmt(window.endSeconds)}.`,
        });
      }
      if (
        (mostlySilent ||
          audibleRatio < AUDIO_MIN_COVERAGE ||
          windowRmsDb === null ||
          windowRmsDb <= AUDIO_SILENCE_RMS_DBFS) &&
        unexpectedForWindow === 0
      ) {
        unexpectedSilentWindows.push({
          startSeconds: window.startSeconds,
          endSeconds: window.endSeconds,
          reason: `Expected ${label} is mostly silent (audible ${(audibleRatio * 100).toFixed(0)}%).`,
        });
      }

      if (
        audibleRatio >= AUDIO_MIN_COVERAGE &&
        windowRmsDb !== null &&
        windowRmsDb > AUDIO_SILENCE_RMS_DBFS
      ) {
        windowLevels.push(round(windowRmsDb, 1));
      }
    }

    // ── Truncated narration (against expected end + subtitle support) ────
    if (audioStreams > 0 && expected.length > 0) {
      const compositionEndSeconds = composition
        ? getCompositionDuration(composition) / composition.fps
        : 0;
      let subtitleSupportEnd = lastExpectedEnd;
      if (composition) {
        for (const cue of composition.subtitles) {
          const cueStart = cue.startFrame / composition.fps;
          const cueEnd = cue.endFrame / composition.fps;
          const overlapsExpectation = expectedMerged.some(
            (window) => cueStart < window.endSeconds && cueEnd > window.startSeconds,
          );
          if (!overlapsExpectation) continue;
          const bounded =
            compositionEndSeconds > 0 ? Math.min(cueEnd, compositionEndSeconds) : cueEnd;
          subtitleSupportEnd = Math.max(subtitleSupportEnd, bounded);
        }
      }
      const lastAudibleEnd = lastAudibleSeconds ?? 0;
      if (lastAudibleEnd < subtitleSupportEnd - AUDIO_TRUNCATION_TOLERANCE_SECONDS) {
        errors.push({
          severity: "error",
          code: "narration_truncated",
          message: `The last audible audio ends at ${fmt(lastAudibleEnd)}, ${fmt(subtitleSupportEnd - lastAudibleEnd)} before expected narration ends at ${fmt(subtitleSupportEnd)}.`,
          detail: {
            lastAudibleSeconds: lastAudibleSeconds === null ? null : round3(lastAudibleEnd),
            expectedNarrationEndSeconds: round3(subtitleSupportEnd),
            lastExpectedNarrationEndSeconds: lastExpectedEnd,
            subtitleSupportEndSeconds: round3(subtitleSupportEnd),
            audioDurationSeconds: round3(audioEnd),
          },
        });
      }
    }

    // ── Intentional silences (outside narration expectations) ────────────
    const silenceCandidates: AudioTimeWindow[] = [...silentMerged];
    // AAC encoding adds a few milliseconds of priming/padding beyond the video
    // duration. Treat that tail as encoder padding rather than reported silence
    // when it is within the same tolerance used for audio/video duration checks.
    const clampedAudioEnd =
      videoEnd > 0 &&
      audioEnd > videoEnd &&
      audioEnd - videoEnd <= AUDIO_VIDEO_DURATION_TOLERANCE_SECONDS
        ? videoEnd
        : audioEnd;
    if (audioEnd > pcmDuration + 1e-6 && clampedAudioEnd > pcmDuration + 1e-6) {
      silenceCandidates.push({ startSeconds: pcmDuration, endSeconds: clampedAudioEnd });
    }
    if (videoEnd > audioEnd + 1e-6) {
      silenceCandidates.push({ startSeconds: audioEnd, endSeconds: videoEnd });
    }
    const intentionalRaw = subtractWindows(mergeWindows(silenceCandidates), expectedMerged);
    // ffmpeg's silencedetect can extend the last silent window by AAC padding.
    // When audio and video lengths agree within tolerance, report silence only
    // up to the video end instead of exposing codec padding as extra duration.
    const audioMatchesVideo =
      videoEnd > 0 && Math.abs(audioEnd - videoEnd) <= AUDIO_VIDEO_DURATION_TOLERANCE_SECONDS;
    const intentionalNormalized = intentionalRaw.map((window) => ({
      startSeconds: window.startSeconds,
      endSeconds: audioMatchesVideo && window.endSeconds > videoEnd ? videoEnd : window.endSeconds,
    }));
    const intentionalSilences: IntentionalSilence[] = intentionalNormalized
      .filter((window) => window.endSeconds - window.startSeconds >= MIN_REPORTED_SILENCE_SECONDS)
      .map((window) => {
        let reason: string;
        if (expectedMerged.length === 0) reason = "no_narration_expected";
        else if (window.endSeconds <= firstExpectedStart + 0.05) reason = "before_first_narration";
        else if (window.startSeconds >= lastExpectedEnd - 0.05) reason = "after_last_narration";
        else reason = "between_narration_windows";
        return {
          startSeconds: round3(window.startSeconds),
          endSeconds: round3(window.endSeconds),
          reason,
        };
      });

    // ── Speech / music levels and balance ────────────────────────────────
    const hasMusicTracks = composition?.audio.some((track) => track.role === "music") ?? false;
    const speechRmsRaw =
      pcm && expectedMerged.length > 0 ? rmsDbForRanges(pcm, expectedMerged) : null;
    const speechRmsDb = speechRmsRaw === null ? null : round(speechRmsRaw, 1);
    let musicRmsRaw: number | null = null;
    if (pcm && hasMusicTracks && pcmDuration > 0) {
      const musicRanges = subtractWindows(
        [{ startSeconds: 0, endSeconds: pcmDuration }],
        expectedMerged,
      );
      musicRmsRaw = rmsDbForRanges(pcm, musicRanges);
    }
    const musicRmsDb = musicRmsRaw === null ? null : round(musicRmsRaw, 1);

    if (hasMusicTracks && speechRmsRaw !== null && musicRmsRaw !== null) {
      const differenceDb = musicRmsRaw - speechRmsRaw;
      if (differenceDb > AUDIO_MUSIC_OVER_NARRATION_ERROR_DB) {
        errors.push({
          severity: "error",
          code: "music_overpowers_narration",
          message: `Music outside narration is ${differenceDb.toFixed(1)} dB louder than narration (${musicRmsRaw.toFixed(1)} vs ${speechRmsRaw.toFixed(1)} dBFS); narration will be hard to hear.`,
          detail: {
            musicRmsDb: round(musicRmsRaw, 1),
            speechRmsDb: round(speechRmsRaw, 1),
            differenceDb: round(differenceDb, 1),
          },
        });
      } else if (differenceDb > AUDIO_MUSIC_OVER_NARRATION_WARN_DB) {
        warnings.push({
          severity: "warning",
          code: "music_overpowers_narration",
          message: `Music outside narration is ${differenceDb.toFixed(1)} dB louder than narration (${musicRmsRaw.toFixed(1)} vs ${speechRmsRaw.toFixed(1)} dBFS).`,
          detail: {
            musicRmsDb: round(musicRmsRaw, 1),
            speechRmsDb: round(speechRmsRaw, 1),
            differenceDb: round(differenceDb, 1),
          },
        });
      }
    }
    if (windowLevels.length >= 2) {
      const spreadDb = Math.max(...windowLevels) - Math.min(...windowLevels);
      if (spreadDb > AUDIO_NARRATION_SPREAD_WARN_DB) {
        warnings.push({
          severity: "warning",
          code: "narration_level_inconsistent",
          message: `Narration level varies by ${spreadDb.toFixed(1)} dB across ${windowLevels.length} windows (${windowLevels.map((level) => level.toFixed(1)).join(", ")} dBFS).`,
          detail: { windowLevelsDb: windowLevels, spreadDb: round(spreadDb, 1) },
        });
      }
    }

    // ── Aggregate coverage ───────────────────────────────────────────────
    const coverageRatio =
      totalExpected > 0 ? round3(Math.max(0, Math.min(1, audibleInExpected / totalExpected))) : 1;

    unexpectedSilentWindows.sort(
      (a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds,
    );
    const issues = [...errors, ...warnings];
    return {
      ok: errors.length === 0,
      errors,
      warnings,
      audioStreams,
      videoStreams: videoStreams.length,
      audioCodec,
      videoCodec,
      sampleRate,
      channels,
      audioDurationSeconds: round3(audioEnd),
      videoDurationSeconds: round3(videoEnd),
      formatDurationSeconds: round3(formatDurationSeconds),
      coverageRatio,
      expectedNarrationWindows: expected,
      audibleWindows: audibleMerged.map((window) => ({
        startSeconds: round3(window.startSeconds),
        endSeconds: round3(window.endSeconds),
      })),
      unexpectedSilentWindows,
      intentionalSilences,
      lastAudibleSeconds,
      speechRmsDb,
      musicRmsDb,
      issues,
      probedAt: new Date().toISOString(),
    };
  } catch (error) {
    return audioProbeFailure(error, composition);
  }
}
