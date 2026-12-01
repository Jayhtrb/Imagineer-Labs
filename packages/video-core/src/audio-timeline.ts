import { clamp01 } from "./easing";
import type { Asset, AudioRole, AudioTrack, Composition, SubtitleCue } from "./schema";
import { getCompositionDuration, getSceneSpans } from "./timeline";

/**
 * Audio timeline: resolves scene-anchored tracks to absolute frames, derives
 * track lengths from asset durations, and computes per-role gain with music
 * ducking. Shared by the browser Player and the MP4 renderer so both mix the
 * same way.
 */

export interface ResolvedAudioTrack {
  track: AudioTrack;
  /** Absolute start frame (inclusive). */
  start: number;
  /** Absolute end frame (exclusive), clipped to the composition. */
  end: number;
}

/** Natural length of an asset in frames, when known. */
export function assetDurationFrames(asset: Asset | undefined, fps: number): number | undefined {
  if (!asset) return undefined;
  if (asset.kind === "voice") return Math.ceil((asset.durationMs / 1000) * fps);
  if (asset.kind === "synth") return Math.ceil(asset.durationSeconds * fps);
  return undefined;
}

export function resolveAudioTracks(c: Composition): ResolvedAudioTrack[] {
  const total = getCompositionDuration(c);
  const sceneStart = new Map(getSceneSpans(c).map((s) => [s.scene.id, s.start]));
  return c.audio.map((track) => {
    const start = (track.sceneId ? (sceneStart.get(track.sceneId) ?? 0) : 0) + track.startFrame;
    const natural = assetDurationFrames(c.assets[track.assetId], c.fps);
    const trimmedNatural =
      natural === undefined
        ? undefined
        : Math.max(0, natural - Math.round(track.trimStartSeconds * c.fps));
    const length = track.durationInFrames ?? trimmedNatural ?? total - start;
    return {
      track,
      start: Math.min(start, total),
      end: Math.max(Math.min(start, total), Math.min(total, start + length)),
    };
  });
}

const SPEECH_ROLES: readonly AudioRole[] = ["voiceover", "dialogue"];

/** Frame windows where speech plays (merged). */
export function getSpeechWindows(
  resolved: readonly ResolvedAudioTrack[],
): { start: number; end: number }[] {
  const windows = resolved
    .filter((r) => SPEECH_ROLES.includes(r.track.role) && r.end > r.start)
    .map((r) => ({ start: r.start, end: r.end }))
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const w of windows) {
    const last = merged.at(-1);
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else merged.push({ ...w });
  }
  return merged;
}

/** Music gain multiplier (0–1) at a frame from ducking, with linear ramps. */
export function getDuckingGain(
  c: Composition,
  windows: readonly { start: number; end: number }[],
  frame: number,
): number {
  const { enabled, musicLevel, fadeFrames } = c.audioMix.ducking;
  if (!enabled || windows.length === 0) return 1;
  let gain = 1;
  for (const w of windows) {
    // depth 1 inside the window, ramping to 0 over `fadeFrames` outside it.
    const depth =
      fadeFrames === 0
        ? frame >= w.start && frame < w.end
          ? 1
          : 0
        : clamp01(
            Math.min(
              (frame - (w.start - fadeFrames)) / fadeFrames,
              (w.end + fadeFrames - frame) / fadeFrames,
            ),
          );
    gain = Math.min(gain, 1 - (1 - musicLevel) * depth);
  }
  return gain;
}

/** Final gain of a track at a global frame: track volume × fades × bus level × ducking. */
export function getTrackGain(
  c: Composition,
  resolved: ResolvedAudioTrack,
  frame: number,
  windows = getSpeechWindows(resolveAudioTracks(c)),
): number {
  const { track, start, end } = resolved;
  if (frame < start || frame >= end) return 0;
  let gain = track.volume * c.audioMix[track.role];
  if (track.fadeInFrames > 0) gain *= clamp01((frame - start) / track.fadeInFrames);
  if (track.fadeOutFrames > 0) gain *= clamp01((end - frame) / track.fadeOutFrames);
  if (track.role === "music") gain *= getDuckingGain(c, windows, frame);
  return gain;
}

/**
 * Minimum frames each scene needs so its scene-anchored narration/dialogue
 * fits. Editors use this to extend scenes after (re)generating speech.
 */
export function getRequiredSceneDurations(c: Composition): Record<string, number> {
  const required: Record<string, number> = {};
  for (const track of c.audio) {
    if (!track.sceneId) continue;
    const natural = track.durationInFrames ?? assetDurationFrames(c.assets[track.assetId], c.fps);
    if (natural === undefined) continue;
    required[track.sceneId] = Math.max(required[track.sceneId] ?? 0, track.startFrame + natural);
  }
  return required;
}

/** Builds subtitle cues from word timings (ms, relative to `startFrame`). */
export function cuesFromWordTimings(
  words: readonly { text: string; startMs: number; endMs: number }[],
  startFrame: number,
  fps: number,
  { maxChars = 42, maxGapMs = 700 }: { maxChars?: number; maxGapMs?: number } = {},
): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  let line: (typeof words)[number][] = [];
  const flush = () => {
    if (!line.length) return;
    const first = line[0]!;
    const last = line.at(-1)!;
    const s = startFrame + Math.floor((first.startMs / 1000) * fps);
    const e = Math.max(s + 1, startFrame + Math.ceil((last.endMs / 1000) * fps));
    cues.push({ startFrame: s, endFrame: e, text: line.map((w) => w.text).join(" ") });
    line = [];
  };
  for (const word of words) {
    const prev = line.at(-1);
    const length = line.reduce((n, w) => n + w.text.length + 1, 0) + word.text.length;
    if (prev && (length > maxChars || word.startMs - prev.endMs > maxGapMs)) flush();
    line.push(word);
    if (/[.!?]$/.test(word.text)) flush();
  }
  flush();
  // Never overlap: each cue ends where the next begins at the latest.
  for (let i = 0; i < cues.length - 1; i++)
    cues[i]!.endFrame = Math.min(cues[i]!.endFrame, cues[i + 1]!.startFrame);
  return cues;
}
