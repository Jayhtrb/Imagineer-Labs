import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { assertComposition, type CompositionInput } from "@imagineer/video-core";
import { AssetError, inlineImageAssets, loadAudioAsset } from "./assets";
import { buildFfmpegArgs } from "./ffmpeg";
import { BUNDLED_FONTS } from "./fonts";
import { RenderError, renderStill, renderVideo } from "./render";

const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function tiny(overrides: Partial<CompositionInput> = {}): CompositionInput {
  return {
    schemaVersion: 1,
    name: "Tiny",
    width: 160,
    height: 90,
    fps: 10,
    assets: {
      dot: { kind: "image", src: PNG_1PX },
      tone: {
        kind: "synth",
        durationSeconds: 2,
        waveform: "sine",
        notes: [{ time: 0, duration: 1.5, midi: 69, velocity: 1 }],
      },
    },
    audio: [
      {
        id: "tone",
        assetId: "tone",
        startFrame: 2,
        volume: 0.8,
        fadeInFrames: 2,
        fadeOutFrames: 2,
      },
    ],
    subtitles: [{ startFrame: 0, endFrame: 10, text: "Hello" }],
    scenes: [
      {
        id: "a",
        durationInFrames: 10,
        background: "#ff6b1a",
        layers: [
          { id: "t", type: "text", text: "Hi", x: 80, y: 45, fontSize: 24 },
          { id: "i", type: "image", assetId: "dot", x: 20, y: 20, width: 20, height: 20 },
        ],
      },
      {
        id: "b",
        durationInFrames: 10,
        background: "#8b4dff",
        transitionIn: { type: "fade", durationInFrames: 4 },
        layers: [],
      },
    ],
    ...overrides,
  };
}

const hasFfmpeg = spawnSync(process.env.FFMPEG_PATH ?? "ffmpeg", ["-version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "renderer-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("buildFfmpegArgs", () => {
  const composition = assertComposition(tiny());

  it("encodes H.264/yuv420p with mixed, delayed and faded audio plus soft subtitles", () => {
    const args = buildFfmpegArgs({
      composition,
      durationInFrames: 16,
      output: "/out.mp4",
      audio: [{ track: composition.audio[0]!, path: "/a.wav" }],
      subtitlesPath: "/s.srt",
    });
    const joined = args.join(" ");
    expect(joined).toContain("-f rawvideo -pix_fmt rgba -s 160x90 -r 10 -i pipe:0");
    expect(joined).toContain("-i /a.wav -i /s.srt");
    expect(joined).toMatch(/\[1:a\]atrim=start=0\.0000:duration=1\.4000,asetpts=PTS-STARTPTS/);
    expect(joined).toContain("afade=t=in:st=0:d=0.2000");
    expect(joined).toContain("afade=t=out:st=1.2000:d=0.2000");
    expect(joined).toContain("adelay=200:all=1");
    expect(joined).toContain("amix=inputs=1:normalize=0");
    expect(joined).toContain("-map 0:v -map [aout] -map 2:s");
    expect(joined).toContain("-c:v libx264");
    expect(joined).toContain("-pix_fmt yuv420p");
    expect(joined).toContain("-c:s mov_text");
    expect(args.slice(-5)).toEqual(["-t", "1.6000", "-movflags", "+faststart", "/out.mp4"]);
  });

  it("omits audio and subtitle mapping when absent", () => {
    const joined = buildFfmpegArgs({
      composition,
      durationInFrames: 16,
      output: "/o.mp4",
      audio: [],
      subtitlesPath: null,
    }).join(" ");
    expect(joined).not.toContain("filter_complex");
    expect(joined).not.toContain("-c:a");
    expect(joined).not.toContain("mov_text");
  });
});

describe("asset policy", () => {
  it("keeps data URIs and blocks remote hosts by default", async () => {
    const c = assertComposition(tiny());
    expect((await inlineImageAssets(c)).assets.dot).toEqual(c.assets.dot);

    const remote = assertComposition(
      tiny({ assets: { dot: { kind: "image", src: "https://cdn.example.com/x.png" } }, audio: [] }),
    );
    await expect(inlineImageAssets(remote)).rejects.toBeInstanceOf(AssetError);
  });

  it("downloads allow-listed hosts and inlines them", async () => {
    const remote = assertComposition(
      tiny({ assets: { dot: { kind: "image", src: "https://cdn.example.com/x.png" } }, audio: [] }),
    );
    const fetchMock = vi.fn(
      async () =>
        new Response(Buffer.from("png-bytes"), { headers: { "content-type": "image/png" } }),
    );
    const inlined = await inlineImageAssets(remote, {
      allowedHosts: ["cdn.example.com"],
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(inlined.assets.dot).toEqual({
      kind: "image",
      src: `data:image/png;base64,${Buffer.from("png-bytes").toString("base64")}`,
    });
  });

  it("rejects non-image downloads and oversized assets", async () => {
    const remote = assertComposition(
      tiny({ assets: { dot: { kind: "image", src: "https://cdn.example.com/x" } }, audio: [] }),
    );
    const html = vi.fn(
      async () => new Response("<html>", { headers: { "content-type": "text/html" } }),
    );
    await expect(
      inlineImageAssets(remote, {
        allowedHosts: ["cdn.example.com"],
        fetch: html as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/Unsupported image type/);
    await expect(inlineImageAssets(assertComposition(tiny()), { maxBytes: 10 })).rejects.toThrow(
      /too large/,
    );
  });

  describe("library images", () => {
    const png = Buffer.from(PNG_1PX.split(",")[1]!, "base64");
    const sha = createHash("sha256").update(png).digest("hex");
    const withLibrary = (sha256 = sha) =>
      assertComposition(
        tiny({
          assets: {
            dot: {
              kind: "library_image",
              libraryAssetId: "0f0e0d0c-0b0a-4908-8706-050403020100",
              sha256,
              width: 1,
              height: 1,
            },
          },
          audio: [],
        }),
      );

    it("inlines resolved bytes after verifying the pinned SHA-256 and real format", async () => {
      const resolve = vi.fn(async () => png);
      const inlined = await inlineImageAssets(withLibrary(), { resolveLibraryImage: resolve });
      expect(resolve).toHaveBeenCalledWith(
        expect.objectContaining({ libraryAssetId: "0f0e0d0c-0b0a-4908-8706-050403020100" }),
      );
      expect(inlined.assets.dot).toEqual({ kind: "image", src: PNG_1PX });
      expect(
        await renderStill({
          composition: withLibrary(),
          frame: 0,
          assets: { resolveLibraryImage: resolve },
        }),
      ).toBeInstanceOf(Buffer);
    });

    it("fails clearly without a resolver, on a hash mismatch, or on non-image bytes", async () => {
      await expect(inlineImageAssets(withLibrary())).rejects.toThrow(/no library resolver/);
      await expect(
        inlineImageAssets(withLibrary("b".repeat(64)), { resolveLibraryImage: async () => png }),
      ).rejects.toThrow(/integrity check/);
      const html = Buffer.from("<html>");
      await expect(
        inlineImageAssets(withLibrary(createHash("sha256").update(html).digest("hex")), {
          resolveLibraryImage: async () => html,
        }),
      ).rejects.toThrow(/not a PNG, JPEG or WebP/);
    });
  });

  it("synthesizes WAV audio for synth assets", async () => {
    const wav = await loadAudioAsset(assertComposition(tiny()).assets.tone!);
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
  });
});

describe("rendering", () => {
  it("bundles the fonts it renders with", () => {
    for (const font of BUNDLED_FONTS) expect(existsSync(font)).toBe(true);
  });

  it("renders a PNG still at the composition size", async () => {
    const png = await renderStill({ composition: tiny(), frame: 3 });
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(160);
    expect(png.readUInt32BE(20)).toBe(90);
  });

  it("rejects invalid compositions before doing any work", async () => {
    await expect(
      renderVideo({ composition: { ...tiny(), width: 161 }, output: join(dir, "x.mp4") }),
    ).rejects.toThrow(/even/);
  });

  it.skipIf(!hasFfmpeg)("renders an MP4 with video, audio and subtitle streams", async () => {
    const output = join(dir, "tiny.mp4");
    const progress: number[] = [];
    const result = await renderVideo({
      composition: tiny(),
      output,
      onProgress: (p) => progress.push(p.frame),
    });

    expect(result.frames).toBe(16);
    expect(progress.at(-1)).toBe(16);
    expect(statSync(output).size).toBeGreaterThan(1000);

    const probe = JSON.parse(
      execFileSync("ffprobe", [
        "-v",
        "error",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
        output,
      ]).toString(),
    ) as {
      streams: { codec_type: string; codec_name: string; width?: number; nb_frames?: string }[];
      format: { duration: string };
    };
    const byType = Object.fromEntries(probe.streams.map((s) => [s.codec_type, s]));
    expect(byType.video).toMatchObject({ codec_name: "h264", width: 160, nb_frames: "16" });
    expect(byType.audio?.codec_name).toBe("aac");
    expect(byType.subtitle?.codec_name).toBe("mov_text");
    expect(Number(probe.format.duration)).toBeCloseTo(1.6, 1);
  });

  it.skipIf(!hasFfmpeg)("can be canceled", async () => {
    const controller = new AbortController();
    const promise = renderVideo({
      composition: tiny(),
      output: join(dir, "canceled.mp4"),
      signal: controller.signal,
      onProgress: (p) => p.frame === 3 && controller.abort(),
    });
    await expect(promise).rejects.toBeInstanceOf(RenderError);
  });

  it("reports a missing ffmpeg binary clearly", async () => {
    await expect(
      renderVideo({
        composition: tiny(),
        output: join(dir, "nope.mp4"),
        ffmpegPath: "/nonexistent/ffmpeg",
      }),
    ).rejects.toThrow(/Could not start ffmpeg/);
  });
});
