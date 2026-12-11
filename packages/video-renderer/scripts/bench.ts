/**
 * Render benchmark: compares sequential and pooled frame rendering.
 *
 *   FRAMES=240 pnpm --filter @imagineer/video-renderer bench
 *   FRAMES=240 RENDER_WORKERS=1 pnpm --filter @imagineer/video-renderer bench
 */
import { createDemoComposition } from "@imagineer/video-core";
import { renderVideo } from "../src/index";

const frames = Number(process.env.FRAMES ?? 120);
const workers = process.env.RENDER_WORKERS ? Number(process.env.RENDER_WORKERS) : undefined;
const result = await renderVideo({
  composition: createDemoComposition({ width: 1080, height: 1920, fps: 30 }),
  output: `/tmp/imagineer-bench-${workers ?? "auto"}.mp4`,
  maxFrames: frames,
  ...(workers ? { workerCount: workers } : {}),
  onProgress: () => {},
});
console.log(
  `${frames} frames: ${result.renderMs} ms = ${(result.renderMs / result.frames).toFixed(1)} ms/frame (workers=${workers ?? "auto"})`,
);
