import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { assertComposition } from "@imagineer/video-core";
import { renderStill, renderVideo } from "../../src/index";
import { buildLongform, buildScene, SHOWCASE_NAMES, type ShowcaseName } from "./scenes";

const OUT = "/tmp/showcase";
const MODE = process.env.MODE ?? "validate";

function summary(name: string, frames: number, renderMs: number, maxRssKb: number, cpuPct: number) {
  return {
    name,
    frames,
    renderMs: Math.round(renderMs),
    msPerFrame: Number((renderMs / frames).toFixed(1)),
    maxRssMb: Math.round(maxRssKb / 1024),
    cpuPct,
    fps: Number(((frames * 1000) / renderMs).toFixed(2)),
  };
}

async function main() {
  await mkdir(OUT, { recursive: true });

  if (MODE === "validate") {
    for (const name of SHOWCASE_NAMES) {
      try {
        assertComposition(buildScene(name));
        console.log("OK  ", name);
      } catch (error) {
        console.log(
          "FAIL",
          name,
          "→",
          error instanceof Error ? error.message.slice(0, 400) : error,
        );
        process.exitCode = 1;
      }
    }
    for (const seconds of [15, 30]) {
      try {
        assertComposition(buildLongform("cinematic-title", seconds));
        console.log("OK   longform", seconds);
      } catch (error) {
        console.log(
          "FAIL longform",
          seconds,
          "→",
          error instanceof Error ? error.message.slice(0, 400) : error,
        );
        process.exitCode = 1;
      }
    }
    return;
  }

  if (MODE === "cold") {
    const comp = buildScene("cinematic-title");
    const start = performance.now();
    const cpu0 = process.cpuUsage();
    const result = await renderVideo({
      composition: comp,
      output: `${OUT}/cold.mp4`,
      onProgress: () => {},
    });
    const cpu = process.cpuUsage(cpu0);
    const wall = performance.now() - start;
    console.log(
      JSON.stringify(
        summary(
          "cold-cinematic-5s",
          result.frames,
          wall,
          process.resourceUsage().maxRSS,
          Math.round(((cpu.user + cpu.system) / 1000 / wall) * 100),
        ),
      ),
    );
    return;
  }

  if (MODE === "compare") {
    const sceneName = (process.env.SCENE as ShowcaseName | undefined) ?? "particles-glow";
    const comp = buildScene(sceneName);
    assertComposition(comp);
    for (const workers of [1, 2, 3]) {
      const cpu0 = process.cpuUsage();
      const start = performance.now();
      const result = await renderVideo({
        composition: comp,
        output: `${OUT}/compare-${workers}.mp4`,
        workerCount: workers,
        onProgress: () => {},
      });
      const cpu = process.cpuUsage(cpu0);
      const wall = performance.now() - start;
      console.log(
        JSON.stringify({
          ...summary(
            `${sceneName}-workers-${workers}`,
            result.frames,
            wall,
            process.resourceUsage().maxRSS,
            Math.round(((cpu.user + cpu.system) / 1000 / wall) * 100),
          ),
          workers,
        }),
      );
    }
    return;
  }

  if (MODE === "warm") {
    for (let pass = 0; pass < 2; pass++) {
      const comp = buildScene("cinematic-title");
      const start = performance.now();
      const cpu0 = process.cpuUsage();
      const result = await renderVideo({
        composition: comp,
        output: `${OUT}/warm-${pass}.mp4`,
        onProgress: () => {},
      });
      const cpu = process.cpuUsage(cpu0);
      const wall = performance.now() - start;
      console.log(
        JSON.stringify(
          summary(
            `warm-${pass + 1}-cinematic-5s`,
            result.frames,
            wall,
            process.resourceUsage().maxRSS,
            Math.round(((cpu.user + cpu.system) / 1000 / wall) * 100),
          ),
        ),
      );
    }
    return;
  }

  // MODE=render: all eight scenes, stills + MP4 + determinism, then duration scaling.
  const results: unknown[] = [];
  for (const name of SHOWCASE_NAMES as ShowcaseName[]) {
    const comp = buildScene(name);
    assertComposition(comp);
    const hashes: string[] = [];
    for (const frame of [20, 75, 120]) {
      const png = await renderStill({ composition: comp, frame });
      await writeFile(`${OUT}/${name}-f${String(frame).padStart(3, "0")}.png`, png);
      hashes.push(createHash("sha256").update(png).digest("hex").slice(0, 16));
    }
    const cpu0 = process.cpuUsage();
    const start = performance.now();
    const result = await renderVideo({
      composition: comp,
      output: `${OUT}/${name}.mp4`,
      onProgress: () => {},
    });
    const cpu = process.cpuUsage(cpu0);
    const wall = performance.now() - start;
    const repeat = await renderStill({ composition: comp, frame: 75 });
    const repeatHash = createHash("sha256").update(repeat).digest("hex").slice(0, 16);
    const row = {
      ...summary(
        name,
        result.frames,
        wall,
        process.resourceUsage().maxRSS,
        Math.round(((cpu.user + cpu.system) / 1000 / wall) * 100),
      ),
      deterministic: hashes[1] === repeatHash,
      stillHashes: hashes,
    };
    results.push(row);
    console.log(JSON.stringify(row));
  }

  for (const seconds of [5, 15, 30]) {
    const comp = buildLongform("cinematic-title", seconds);
    assertComposition(comp);
    const cpu0 = process.cpuUsage();
    const start = performance.now();
    const result = await renderVideo({
      composition: comp,
      output: `${OUT}/cinematic-${seconds}s.mp4`,
      onProgress: () => {},
    });
    const cpu = process.cpuUsage(cpu0);
    const wall = performance.now() - start;
    const row = summary(
      `cinematic-${seconds}s`,
      result.frames,
      wall,
      process.resourceUsage().maxRSS,
      Math.round(((cpu.user + cpu.system) / 1000 / wall) * 100),
    );
    results.push(row);
    console.log(JSON.stringify(row));
  }

  await writeFile(`${OUT}/results.json`, JSON.stringify(results, null, 2));
}

main().catch((error) => {
  console.error("SHOWCASE FAILED", error);
  process.exit(1);
});
