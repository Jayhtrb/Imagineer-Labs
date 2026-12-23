import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface OutputProbe {
  durationSeconds: number;
  videoStreams: number;
  audioStreams: number;
  subtitleStreams: number;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasSubtitles: boolean;
  probedAt: string;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string };
}

function ffprobePath(ffmpegPath?: string): string {
  return ffmpegPath ? join(dirname(ffmpegPath), "ffprobe") : "ffprobe";
}

function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [num, den] = rate.split("/").map(Number);
  if (!num || !Number.isFinite(num)) return 0;
  if (!den || !Number.isFinite(den) || den === 0) return num;
  return num / den;
}

/**
 * Probes the rendered MP4 with ffprobe. This is the actual output validation
 * input for the delivery QA stage: stream counts/codecs, duration and
 * resolution. Throws when the file cannot be probed.
 */
export async function probeRenderedOutput(
  filePath: string,
  ffmpegPath?: string,
): Promise<OutputProbe> {
  const { stdout } = await execFileAsync(
    ffprobePath(ffmpegPath),
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout) as FfprobeOutput;
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  const videoStreams = streams.filter((stream) => stream.codec_type === "video").length;
  const audioStreams = streams.filter((stream) => stream.codec_type === "audio").length;
  const subtitleStreams = streams.filter((stream) => stream.codec_type === "subtitle").length;
  const formatDuration = Number.parseFloat(parsed.format?.duration ?? "");
  const streamDuration = Number.parseFloat(video?.duration ?? "");
  const durationSeconds =
    (Number.isFinite(formatDuration) && formatDuration > 0 ? formatDuration : streamDuration) || 0;
  return {
    durationSeconds: Math.round(durationSeconds * 1000) / 1000,
    videoStreams,
    audioStreams,
    subtitleStreams,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    width: Math.round(video?.width ?? 0),
    height: Math.round(video?.height ?? 0),
    fps: Math.round(parseRate(video?.r_frame_rate ?? video?.avg_frame_rate) * 1000) / 1000,
    hasAudio: audioStreams > 0,
    hasSubtitles: subtitleStreams > 0,
    probedAt: new Date().toISOString(),
  };
}
