import type { Composition, SubtitleCue } from "./schema";

function pad(n: number, size = 2): string {
  return String(n).padStart(size, "0");
}

function timestamp(frame: number, fps: number, separator: "." | ","): string {
  const totalMs = Math.round((frame / fps) * 1000);
  const ms = totalMs % 1000;
  const s = Math.floor(totalMs / 1000) % 60;
  const m = Math.floor(totalMs / 60_000) % 60;
  const h = Math.floor(totalMs / 3_600_000);
  return `${pad(h)}:${pad(m)}:${pad(s)}${separator}${pad(ms, 3)}`;
}

function sortedCues(cues: readonly SubtitleCue[]): SubtitleCue[] {
  return [...cues].sort((a, b) => a.startFrame - b.startFrame);
}

/** Removes characters that would break cue framing ("-->", blank lines). */
function sanitize(text: string): string {
  return text
    .replace(/-->/g, "→")
    .replace(/\r/g, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

export function toWebVtt(c: Pick<Composition, "subtitles" | "fps">): string {
  const body = sortedCues(c.subtitles)
    .map(
      (cue) =>
        `${timestamp(cue.startFrame, c.fps, ".")} --> ${timestamp(cue.endFrame, c.fps, ".")}\n${sanitize(cue.text)}`,
    )
    .join("\n\n");
  return `WEBVTT\n\n${body}${body ? "\n" : ""}`;
}

export function toSrt(c: Pick<Composition, "subtitles" | "fps">): string {
  return sortedCues(c.subtitles)
    .map(
      (cue, i) =>
        `${i + 1}\n${timestamp(cue.startFrame, c.fps, ",")} --> ${timestamp(cue.endFrame, c.fps, ",")}\n${sanitize(cue.text)}\n`,
    )
    .join("\n");
}
