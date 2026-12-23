import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { probeRenderedOutput, type OutputProbe } from "./probe";

export class MixedAssemblyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MixedAssemblyError";
  }
}

export interface AssemblyClip {
  bucket?: string;
  path: string;
  browserJobId?: string;
  engine?: string;
}

/**
 * Transition into a scene, carried from the composition's `transitionIn`.
 * `type` is normally one of cut/fade/slide/wipe/zoom; unknown types are
 * accepted by the parser and fall back to an xfade `fade` at assembly time.
 */
export interface AssemblyTransition {
  type: string;
  durationInFrames: number;
}

export interface AssemblyScene {
  sceneId: string;
  startFrame: number;
  endFrame: number;
  clip?: AssemblyClip;
  /**
   * Transition into this scene. Ignored for the first scene; `cut` is
   * normalised away. Applied at assembly time only at boundaries where at
   * least one adjacent scene is a browser clip (base→base transitions are
   * already baked into the base render).
   */
  transitionIn?: AssemblyTransition;
}

export interface AssemblySpec {
  version: 1;
  totalFrames: number;
  fps: number;
  width: number;
  height: number;
  scenes: AssemblyScene[];
}

const ASSEMBLY_BUCKETS = new Set(["browser-renders", "renders"]);

/**
 * Composition/ffmpeg transition mapping. The local ffmpeg supports these
 * xfade transitions (fade, wipeleft, slideleft, zoomin); unknown or
 * unsupported names fall back to `fade`.
 */
const XFADE_TRANSITION_NAMES: Record<string, string> = {
  fade: "fade",
  wipe: "wipeleft",
  slide: "slideleft",
  zoom: "zoomin",
};

export function xfadeTransitionFor(type: string): string {
  return XFADE_TRANSITION_NAMES[type.trim().toLowerCase()] ?? "fade";
}

export type AssemblyBoundaryMode = "concat" | "xfade";

/** Planned handling of the boundary before scene `index` (index >= 1). */
export interface AssemblyBoundaryPlan {
  /** Scene index whose incoming boundary this is (the boundary is before it). */
  index: number;
  mode: AssemblyBoundaryMode;
  /** xfade transition name when mode is "xfade"; null for concat. */
  transition: string | null;
  /** xfade duration in frames (clamped), or 0 for concat. */
  frames: number;
  /** Cumulative original frames before scene `index` (the xfade offset). */
  offsetFrames: number;
  /** Cloned tail frames appended to the outgoing scene for this boundary. */
  outgoingTailFrames: number;
}

/**
 * Plans how each boundary between consecutive scenes is assembled.
 *
 * Rules:
 *  - Base→base boundaries always concat: the base render already baked the
 *    composition's transition there (double-applying xfade would fade twice).
 *  - Only boundaries where at least one adjacent scene carries a browser clip
 *    may xfade.
 *  - The incoming scene's `transitionIn` drives the boundary. `cut`, a
 *    duration below 2 frames, or a slot shorter than 2 frames means concat.
 *  - The xfade duration is clamped to the shorter adjacent slot.
 *  - The outgoing scene is extended by the same number of cloned tail frames
 *    so the overlap does not shorten the timeline.
 */
export function planAssemblyBoundaries(spec: AssemblySpec): AssemblyBoundaryPlan[] {
  const plans: AssemblyBoundaryPlan[] = [];
  const first = spec.scenes[0];
  if (!first) return plans;
  let offsetFrames = first.endFrame - first.startFrame;
  for (let i = 1; i < spec.scenes.length; i++) {
    const prev = spec.scenes[i - 1]!;
    const scene = spec.scenes[i]!;
    const prevFrames = prev.endFrame - prev.startFrame;
    const nextFrames = scene.endFrame - scene.startFrame;
    const transition = scene.transitionIn;
    let plan: AssemblyBoundaryPlan = {
      index: i,
      mode: "concat",
      transition: null,
      frames: 0,
      offsetFrames,
      outgoingTailFrames: 0,
    };
    if (
      transition &&
      transition.type.trim().toLowerCase() !== "cut" &&
      (prev.clip !== undefined || scene.clip !== undefined) &&
      transition.durationInFrames >= 2
    ) {
      const maxFrames = Math.min(prevFrames, nextFrames);
      if (maxFrames >= 2) {
        const frames = Math.min(transition.durationInFrames, maxFrames);
        plan = {
          index: i,
          mode: "xfade",
          transition: xfadeTransitionFor(transition.type),
          frames,
          offsetFrames,
          outgoingTailFrames: frames,
        };
      }
    }
    plans.push(plan);
    offsetFrames += nextFrames;
  }
  return plans;
}

export function parseAssemblySpec(value: unknown): AssemblySpec {
  if (!value || typeof value !== "object") {
    throw new MixedAssemblyError("Assembly manifest is missing or not an object.");
  }
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) throw new MixedAssemblyError("Assembly manifest version must be 1.");
  const totalFrames = Number(raw.totalFrames);
  const fps = Number(raw.fps);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (
    !Number.isInteger(totalFrames) ||
    totalFrames <= 0 ||
    !(fps > 0) ||
    !(width > 0) ||
    !(height > 0)
  ) {
    throw new MixedAssemblyError("Assembly manifest has invalid frame/format dimensions.");
  }
  if (!Array.isArray(raw.scenes) || raw.scenes.length === 0) {
    throw new MixedAssemblyError("Assembly manifest has no scenes.");
  }
  const scenes: AssemblyScene[] = [];
  let cursor = 0;
  for (let index = 0; index < raw.scenes.length; index++) {
    const entry = raw.scenes[index];
    if (!entry || typeof entry !== "object") {
      throw new MixedAssemblyError("Assembly scene is not an object.");
    }
    const s = entry as Record<string, unknown>;
    const sceneId = String(s.sceneId ?? "");
    const startFrame = Number(s.startFrame);
    const endFrame = Number(s.endFrame);
    if (!sceneId || !Number.isInteger(startFrame) || !Number.isInteger(endFrame)) {
      throw new MixedAssemblyError("Assembly scene has an invalid id or frame range.");
    }
    if (startFrame !== cursor || endFrame <= startFrame) {
      throw new MixedAssemblyError(
        `Assembly scenes must be contiguous: expected start ${cursor} for "${sceneId}", got ${startFrame}..${endFrame}.`,
      );
    }
    cursor = endFrame;
    let clip: AssemblyClip | undefined;
    if (s.clip !== undefined && s.clip !== null) {
      const c = s.clip as Record<string, unknown>;
      const bucket = String(c.bucket ?? "browser-renders");
      const path = String(c.path ?? "");
      if (!ASSEMBLY_BUCKETS.has(bucket) || !path || path.includes("..") || path.startsWith("/")) {
        throw new MixedAssemblyError(
          `Assembly clip for "${sceneId}" has an invalid bucket or path.`,
        );
      }
      clip = {
        bucket,
        path,
        ...(c.browserJobId ? { browserJobId: String(c.browserJobId) } : {}),
        ...(c.engine ? { engine: String(c.engine) } : {}),
      };
    }
    // Optional transitionIn (Wave 1.4). Legacy manifests omit it entirely.
    // The first scene's transitionIn is ignored (there is no previous scene),
    // `cut` normalises to no transition, and unknown types are kept so the
    // planner can fall back to `fade`.
    let transitionIn: AssemblyTransition | undefined;
    if (index > 0 && s.transitionIn !== undefined && s.transitionIn !== null) {
      if (typeof s.transitionIn !== "object") {
        throw new MixedAssemblyError(`Assembly transition for "${sceneId}" is not an object.`);
      }
      const t = s.transitionIn as Record<string, unknown>;
      const type = typeof t.type === "string" ? t.type.trim().toLowerCase() : "";
      if (!type) {
        throw new MixedAssemblyError(
          `Assembly transition for "${sceneId}" is missing a transition type.`,
        );
      }
      const rawDuration = t.durationInFrames;
      if (typeof rawDuration !== "number" || !Number.isFinite(rawDuration)) {
        throw new MixedAssemblyError(
          `Assembly transition for "${sceneId}" has an invalid durationInFrames.`,
        );
      }
      const durationInFrames = Math.max(0, Math.round(rawDuration));
      if (type !== "cut") transitionIn = { type, durationInFrames };
    }
    scenes.push({
      sceneId,
      startFrame,
      endFrame,
      ...(clip ? { clip } : {}),
      ...(transitionIn ? { transitionIn } : {}),
    });
  }
  if (cursor !== totalFrames) {
    throw new MixedAssemblyError(
      `Assembly scenes cover ${cursor} frames but the composition has ${totalFrames}.`,
    );
  }
  if (!scenes.some((s) => s.clip)) {
    throw new MixedAssemblyError("Assembly manifest has no browser clips.");
  }
  return { version: 1, totalFrames, fps, width, height, scenes };
}

function runFfmpeg(ffmpegPath: string, args: string[], signal?: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(code);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
      reject(error);
    };
    const onAbort = () => fail(new MixedAssemblyError("Mixed assembly canceled."));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stderr.on("data", (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-8000);
    });
    child.on("error", (e) => fail(new MixedAssemblyError(`Could not start ffmpeg: ${e.message}`)));
    child.on("close", (code) => {
      if (code === 0) finish(0);
      else
        fail(
          new MixedAssemblyError(
            `Mixed assembly ffmpeg exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
  });
}

/** Loads a validated clip from workspace storage into the job's temp directory. */
async function downloadClip(
  db: SupabaseClient,
  workspaceId: string,
  clip: AssemblyClip,
  dest: string,
): Promise<void> {
  const bucket = clip.bucket ?? "browser-renders";
  if (!clip.path.startsWith(`${workspaceId}/`)) {
    throw new MixedAssemblyError("Assembly clip is outside this workspace's storage folder.");
  }
  const { data, error } = await db.storage.from(bucket).download(clip.path);
  if (error || !data) {
    throw new MixedAssemblyError(
      `Could not download assembly clip ${clip.path}: ${error?.message ?? "empty"}`,
    );
  }
  const bytes = Buffer.from(await data.arrayBuffer());
  if (bytes.length === 0) throw new MixedAssemblyError("Assembly clip is empty.");
  await writeFile(dest, bytes);
}

/** Seconds value for ffmpeg xfade duration/offset options (microsecond precision). */
function secondsValue(frames: number, fps: number): string {
  return (frames / fps).toFixed(6);
}

export interface AssembleResult {
  path: string;
  probe: OutputProbe;
  renderMs: number;
  clipsUsed: number;
}

/**
 * Replaces composition video slots with validated browser-rendered scene clips.
 * The composition's audio and subtitle streams are copied from the base render,
 * so narration timing, music and subtitles stay exactly aligned to the timeline
 * the scene clips were rendered for.
 */
export async function assembleMixedVideo(options: {
  db: SupabaseClient;
  workspaceId: string;
  baseFile: string;
  assembly: unknown;
  workDir: string;
  ffmpegPath?: string;
  jobWidth: number;
  jobHeight: number;
  jobFps: number;
  jobDurationInFrames: number;
  signal?: AbortSignal;
}): Promise<AssembleResult> {
  const started = performance.now();
  const spec = parseAssemblySpec(options.assembly);
  if (
    spec.totalFrames !== options.jobDurationInFrames ||
    Math.abs(spec.fps - options.jobFps) > 0.05 ||
    spec.width !== options.jobWidth ||
    spec.height !== options.jobHeight
  ) {
    throw new MixedAssemblyError(
      `Assembly manifest (${spec.width}x${spec.height}@${spec.fps}, ${spec.totalFrames} frames) does not match the render job (${options.jobWidth}x${options.jobHeight}@${options.jobFps}, ${options.jobDurationInFrames} frames).`,
    );
  }
  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const clipsDir = join(options.workDir, "clips");
  await mkdir(clipsDir, { recursive: true });

  // Download and independently validate every clip before building the graph.
  const inputFiles: string[] = [options.baseFile];
  const clipInputIndex = new Map<number, number>();
  for (let i = 0; i < spec.scenes.length; i++) {
    const scene = spec.scenes[i]!;
    if (!scene.clip) continue;
    const dest = join(clipsDir, `clip-${String(i).padStart(3, "0")}.mp4`);
    await downloadClip(options.db, options.workspaceId, scene.clip, dest);
    const clipProbe = await probeRenderedOutput(dest, ffmpegPath);
    const expected = (scene.endFrame - scene.startFrame) / spec.fps;
    if (
      clipProbe.videoStreams < 1 ||
      clipProbe.width !== spec.width ||
      clipProbe.height !== spec.height ||
      Math.abs(clipProbe.fps - spec.fps) > 0.05 ||
      Math.abs(clipProbe.durationSeconds - expected) > Math.max(0.25, 2 / spec.fps)
    ) {
      throw new MixedAssemblyError(
        `Scene clip for "${scene.sceneId}" failed validation: ${clipProbe.width}x${clipProbe.height}@${clipProbe.fps} ${clipProbe.durationSeconds}s, expected ${spec.width}x${spec.height}@${spec.fps} ${expected}s.`,
      );
    }
    clipInputIndex.set(i, inputFiles.length);
    inputFiles.push(dest);
  }

  // ── Filter graph ────────────────────────────────────────────────────────
  // Cross-engine transitions (Wave 1.4): boundaries where at least one
  // adjacent scene is a browser clip may xfade using the incoming scene's
  // transitionIn. Base→base boundaries keep the base render's already-baked
  // transition (concat, never double-faded).
  //
  // Scheme (verified against local ffmpeg 9; preserves total frame count and
  // audio/subtitle sync, since audio/subs are copied from input 0 untouched):
  //  - For an xfade boundary before scene i with t frames, append t cloned
  //    tail frames to the OUTGOING scene i-1 (tpad stop_mode=clone). The
  //    xfade overlap consumes exactly those t extra frames, so each slot and
  //    the total timeline keep their original length.
  //  - Chain in order: cur = scene0; for each next scene i, xfade(cur, scene_i)
  //    at offset = cumulative original frames before i, or concat(cur, scene_i)
  //    when the boundary has no applicable transition. Because every scene i
  //    carries the t tail clone for its OWN outgoing boundary, cur has length
  //    offset_i + t_i when boundary i is reached, which is exactly what xfade
  //    requires (offset + duration <= main input length).
  //  - All segments share fps, timebase (AVTB), pixel format and SAR so xfade
  //    inputs are compatible.
  //
  // Known limitation (ghost): at a clip→base boundary the incoming base slot
  // comes from the base render, whose first t frames may already contain the
  // base render's baked transition into that scene. The xfade blends those
  // baked frames with cloned outgoing clip frames; we accept this small ghost
  // rather than re-rendering the base.
  const plans = planAssemblyBoundaries(spec);
  const useXfade = plans.some((plan) => plan.mode === "xfade");
  const geometry = `scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2:color=black`;
  const filters: string[] = [];
  let videoMap = "[vout]";

  if (!useXfade) {
    // Legacy path: no boundary applies an xfade (no transitions, cut/short
    // transitions, tiny slots, or only base→base boundaries). Keep the
    // original trim+concat graph unchanged so legacy manifests (and
    // transition-free ones) produce the same output as before.
    const labels: string[] = [];
    spec.scenes.forEach((scene, i) => {
      const frames = scene.endFrame - scene.startFrame;
      const clipIndex = clipInputIndex.get(i);
      if (clipIndex !== undefined) {
        filters.push(
          `[${clipIndex}:v]trim=start_frame=0:end_frame=${frames},setpts=PTS-STARTPTS,${geometry},setsar=1,format=yuv420p[v${i}]`,
        );
      } else {
        filters.push(
          `[0:v]trim=start_frame=${scene.startFrame}:end_frame=${scene.endFrame},setpts=PTS-STARTPTS,${geometry},setsar=1,format=yuv420p[v${i}]`,
        );
      }
      labels.push(`[v${i}]`);
    });
    filters.push(`${labels.join("")}concat=n=${spec.scenes.length}:v=1:a=0[vout]`);
  } else {
    spec.scenes.forEach((scene, i) => {
      const frames = scene.endFrame - scene.startFrame;
      const clipIndex = clipInputIndex.get(i);
      const inputLabel = clipIndex !== undefined ? `[${clipIndex}:v]` : "[0:v]";
      const trim =
        clipIndex !== undefined
          ? `trim=start_frame=0:end_frame=${frames}`
          : `trim=start_frame=${scene.startFrame}:end_frame=${scene.endFrame}`;
      // plans[i] is the boundary before scene i+1; scene i is its outgoing
      // scene, so its cloned tail length is the tail planned for that boundary.
      const tailFrames = plans[i]?.outgoingTailFrames ?? 0;
      const chain = [
        `${inputLabel}${trim}`,
        "setpts=PTS-STARTPTS",
        geometry,
        `fps=${spec.fps}`,
        "settb=AVTB",
        "format=yuv420p",
        "setsar=1",
        ...(tailFrames > 0 ? [`tpad=stop_mode=clone:stop=${tailFrames}`] : []),
      ];
      filters.push(`${chain.join(",")}[v${i}]`);
    });

    let cur = "[v0]";
    for (const plan of plans) {
      const next = `[v${plan.index}]`;
      if (plan.mode === "xfade") {
        const label = `[x${plan.index}]`;
        filters.push(
          `${cur}${next}xfade=transition=${plan.transition}:duration=${secondsValue(plan.frames, spec.fps)}:offset=${secondsValue(plan.offsetFrames, spec.fps)}${label}`,
        );
        cur = label;
      } else {
        const label = `[c${plan.index}]`;
        filters.push(`${cur}${next}concat=n=2:v=1:a=0${label}`);
        cur = label;
      }
    }
    videoMap = cur;
  }

  const output = join(options.workDir, "mixed.mp4");
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  for (const file of inputFiles) args.push("-i", file);
  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    videoMap,
    "-map",
    "0:a?",
    "-map",
    "0:s?",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "copy",
    "-c:s",
    "copy",
    "-movflags",
    "+faststart",
    "-r",
    String(spec.fps),
    output,
  );
  await runFfmpeg(ffmpegPath, args, options.signal);

  const probe = await probeRenderedOutput(output, ffmpegPath);
  const expectedDuration = spec.totalFrames / spec.fps;
  if (
    probe.videoStreams < 1 ||
    probe.width !== spec.width ||
    probe.height !== spec.height ||
    Math.abs(probe.fps - spec.fps) > 0.05 ||
    Math.abs(probe.durationSeconds - expectedDuration) > Math.max(0.3, 2 / spec.fps)
  ) {
    throw new MixedAssemblyError(
      `Mixed output failed validation: ${probe.width}x${probe.height}@${probe.fps} ${probe.durationSeconds}s, expected ${spec.width}x${spec.height}@${spec.fps} ${expectedDuration}s.`,
    );
  }
  return {
    path: output,
    probe,
    renderMs: Math.round(performance.now() - started),
    clipsUsed: clipInputIndex.size,
  };
}
