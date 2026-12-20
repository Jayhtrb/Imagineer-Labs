import { spawn } from "node:child_process";

export interface BrowserMediaProbe {
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  videoStreams: number;
  audioStreams: number;
  subtitleStreams: number;
  videoCodec: string | null;
  audioCodec: string | null;
  bytes: number;
}

/** Runs ffprobe on a rendered MP4 and returns the measured media facts. */
export function probeMedia(
  file: string,
  ffprobePath = process.env.FFPROBE_PATH ?? "ffprobe",
): Promise<BrowserMediaProbe> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffprobePath,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString()));
    child.stderr.on("data", (c: Buffer) => (err += c.toString()));
    child.on("error", (e) =>
      reject(new Error(`Could not start ffprobe (${ffprobePath}): ${e.message}`)),
    );
    child.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(`ffprobe exited ${code}: ${err.trim().split("\n").slice(-3).join(" | ")}`),
        );
        return;
      }
      try {
        const json = JSON.parse(out) as {
          format?: { duration?: string; size?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            avg_frame_rate?: string;
            r_frame_rate?: string;
          }>;
        };
        const streams = json.streams ?? [];
        const video = streams.find((s) => s.codec_type === "video");
        const audio = streams.find((s) => s.codec_type === "audio");
        if (!video) {
          reject(new Error("Rendered file has no video stream."));
          return;
        }
        const ratio = (r?: string): number => {
          if (!r) return 0;
          const [a, b] = r.split("/").map(Number);
          return b ? a / b : a || 0;
        };
        const fps = ratio(video.avg_frame_rate) || ratio(video.r_frame_rate);
        const durationSeconds = Number(json.format?.duration ?? 0);
        if (!(durationSeconds > 0) || !(fps > 0)) {
          reject(new Error("Rendered file has an invalid duration or frame rate."));
          return;
        }
        resolve({
          width: Number(video.width ?? 0),
          height: Number(video.height ?? 0),
          fps: Math.round(fps * 1000) / 1000,
          durationSeconds,
          videoStreams: streams.filter((s) => s.codec_type === "video").length,
          audioStreams: streams.filter((s) => s.codec_type === "audio").length,
          subtitleStreams: streams.filter((s) => s.codec_type === "subtitle").length,
          videoCodec: video.codec_name ?? null,
          audioCodec: audio?.codec_name ?? null,
          bytes: Number(json.format?.size ?? 0),
        });
      } catch (e) {
        reject(new Error(`Could not parse ffprobe output: ${e instanceof Error ? e.message : e}`));
      }
    });
  });
}

/** Short label for logs. */
export function probeSummary(probe: BrowserMediaProbe): string {
  return `${probe.width}x${probe.height} ${probe.fps}fps ${probe.durationSeconds.toFixed(3)}s ${probe.videoCodec ?? "video"}`;
}

export function hasFfmpeg(ffprobePath = process.env.FFPROBE_PATH ?? "ffprobe"): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(ffprobePath, ["-version"], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}
