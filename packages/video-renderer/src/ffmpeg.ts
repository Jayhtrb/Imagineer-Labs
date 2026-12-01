import { getAudioWindow, type AudioTrack, type Composition } from "@imagineer/video-core";

export interface EncodeOptions {
  crf?: number;
  preset?: "ultrafast" | "superfast" | "veryfast" | "faster" | "fast" | "medium" | "slow";
  audioBitrate?: string;
}

export interface AudioInput {
  track: AudioTrack;
  path: string;
}

function seconds(frames: number, fps: number): string {
  return (frames / fps).toFixed(4);
}

/**
 * Builds the ffmpeg argument list. Raw RGBA frames arrive on stdin; audio
 * tracks are trimmed, faded, delayed and mixed; subtitles become a soft
 * mov_text track. Pure function — unit tested without running ffmpeg.
 */
export function buildFfmpegArgs({
  composition,
  durationInFrames,
  output,
  audio,
  subtitlesPath,
  options = {},
}: {
  composition: Composition;
  durationInFrames: number;
  output: string;
  audio: AudioInput[];
  subtitlesPath: string | null;
  options?: EncodeOptions;
}): string[] {
  const { width, height, fps } = composition;
  const total = seconds(durationInFrames, fps);
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "-s",
    `${width}x${height}`,
    "-r",
    String(fps),
    "-i",
    "pipe:0",
  ];

  for (const input of audio) args.push("-i", input.path);
  const subtitleIndex = subtitlesPath ? audio.length + 1 : -1;
  if (subtitlesPath) args.push("-i", subtitlesPath);

  const filters: string[] = [];
  audio.forEach(({ track }, i) => {
    const window = getAudioWindow(track, durationInFrames);
    const length = (window.end - window.start) / fps;
    const delayMs = Math.round((window.start / fps) * 1000);
    const chain = [
      `atrim=start=${track.trimStartSeconds.toFixed(4)}:duration=${length.toFixed(4)}`,
      "asetpts=PTS-STARTPTS",
      "aformat=sample_rates=48000:channel_layouts=stereo",
      `volume=${track.volume.toFixed(3)}`,
    ];
    if (track.fadeInFrames > 0) chain.push(`afade=t=in:st=0:d=${seconds(track.fadeInFrames, fps)}`);
    if (track.fadeOutFrames > 0) {
      const start = Math.max(0, length - track.fadeOutFrames / fps);
      chain.push(`afade=t=out:st=${start.toFixed(4)}:d=${seconds(track.fadeOutFrames, fps)}`);
    }
    if (delayMs > 0) chain.push(`adelay=${delayMs}:all=1`);
    filters.push(`[${i + 1}:a]${chain.join(",")}[a${i}]`);
  });
  if (audio.length > 0) {
    const inputs = audio.map((_, i) => `[a${i}]`).join("");
    filters.push(`${inputs}amix=inputs=${audio.length}:normalize=0:duration=longest,apad[aout]`);
    args.push("-filter_complex", filters.join(";"));
  }

  args.push("-map", "0:v");
  if (audio.length > 0) args.push("-map", "[aout]");
  if (subtitlesPath) args.push("-map", `${subtitleIndex}:s`);

  args.push(
    "-c:v",
    "libx264",
    "-preset",
    options.preset ?? "veryfast",
    "-crf",
    String(options.crf ?? 20),
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(fps),
  );
  if (audio.length > 0) args.push("-c:a", "aac", "-b:a", options.audioBitrate ?? "160k");
  if (subtitlesPath) args.push("-c:s", "mov_text", "-metadata:s:s:0", "language=eng");
  args.push("-t", total, "-movflags", "+faststart", output);
  return args;
}
