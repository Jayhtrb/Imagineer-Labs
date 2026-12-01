/**
 * Renders the code-only demo video locally (no Supabase required).
 *   pnpm render:demo [--width 1920 --height 1080 --fps 30] [--out out/demo.mp4]
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  assertComposition,
  createDemoComposition,
  getCompositionDuration,
  toWebVtt,
} from "@imagineer/video-core";
import { renderStill, renderVideo } from "./render";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    width: { type: "string", default: "1280" },
    height: { type: "string", default: "720" },
    fps: { type: "string", default: "30" },
    out: { type: "string", default: "out/demo.mp4" },
  },
});

if (positionals[0] !== "demo") {
  console.error("Usage: render demo [--width W --height H --fps N --out file.mp4]");
  process.exit(1);
}

const composition = assertComposition(
  createDemoComposition({
    width: Number(values.width),
    height: Number(values.height),
    fps: Number(values.fps),
  }),
);
const out = resolve(process.env.INIT_CWD ?? process.cwd(), values.out!);
await mkdir(dirname(out), { recursive: true });

let lastPct = -1;
const result = await renderVideo({
  composition,
  output: out,
  onProgress: ({ progress }) => {
    const pct = Math.floor(progress * 10) * 10;
    if (pct !== lastPct) {
      lastPct = pct;
      process.stdout.write(`${pct}% `);
    }
  },
});
await writeFile(out.replace(/\.mp4$/, ".vtt"), toWebVtt(composition));
await writeFile(
  out.replace(/\.mp4$/, "-poster.png"),
  await renderStill({ composition, frame: Math.floor(getCompositionDuration(composition) * 0.15) }),
);
console.log(
  `\nRendered ${result.frames} frames (${result.durationSeconds.toFixed(1)}s) in ${(result.renderMs / 1000).toFixed(1)}s → ${out}`,
);
