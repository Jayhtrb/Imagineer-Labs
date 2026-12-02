import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { processNextReference, probeVideo, REFERENCES_BUCKET } from "./analyzer";

const WS = "11111111-1111-4111-8111-111111111111";
const VIDEO = "22222222-2222-4222-8222-222222222222";
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasFfprobe = spawnSync("ffprobe", ["-version"]).status === 0;

function makeVideo(): string {
  const dir = mkdtempSync(join(tmpdir(), "analyzer-test-"));
  const file = join(dir, "input.mp4");
  execFileSync("ffmpeg", [
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=1:size=64x48:rate=10",
    "-pix_fmt",
    "yuv420p",
    "-y",
    file,
  ]);
  return file;
}

function fakeDb({
  row = { id: VIDEO, storage_path: `${WS}/${VIDEO}.mp4` } as Record<string, unknown> | null,
  blob = new Blob([]),
  downloadError = null as { message: string } | null,
} = {}) {
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    void args;
    switch (name) {
      case "claim_reference_video":
        return { data: row ? [row] : [], error: null };
      case "complete_reference_video_probe":
      case "fail_reference_video":
        return { data: true, error: null };
      default:
        throw new Error(`unexpected rpc ${name}`);
    }
  });
  const db = {
    rpc,
    storage: {
      from: (bucket: string) => ({
        download: async () => {
          expect(bucket).toBe(REFERENCES_BUCKET);
          return { data: blob, error: downloadError };
        },
      }),
    },
  };
  return { db: db as unknown as SupabaseClient, rpc };
}

const call = (rpc: ReturnType<typeof fakeDb>["rpc"], name: string) =>
  rpc.mock.calls.find(([n]) => n === name)?.[1] as Record<string, unknown> | undefined;

const config = { workerId: "test-worker" };

describe("video analyzer worker", () => {
  it("is idle when the queue is empty", async () => {
    const { db } = fakeDb({ row: null });
    await expect(processNextReference(db, config)).resolves.toEqual({ status: "idle" });
  });

  it.skipIf(!hasFfmpeg || !hasFfprobe)("probes a tiny generated video", async () => {
    const probe = await probeVideo(makeVideo());
    expect(probe.width).toBe(64);
    expect(probe.height).toBe(48);
    expect(probe.fps).toBeGreaterThan(0);
    expect(probe.durationSeconds).toBeGreaterThan(0.5);
    expect(probe.hasAudio).toBe(false);
    expect(Array.isArray(probe.cuts)).toBe(true);
    expect(Array.isArray(probe.scenes)).toBe(true);
    expect(probe.scenes.length).toBeGreaterThan(0);
  });

  it.skipIf(!hasFfmpeg || !hasFfprobe)(
    "claims, probes and completes a reference video",
    async () => {
      const file = makeVideo();
      const { db, rpc } = fakeDb({
        row: { id: VIDEO, storage_path: `${WS}/${VIDEO}.mp4` },
        blob: new Blob([readFileSync(file)]),
      });
      const outcome = await processNextReference(db, config);
      expect(outcome).toEqual({ status: "probed" });
      expect(call(rpc, "complete_reference_video_probe")).toMatchObject({
        p_video_id: VIDEO,
        p_worker_id: "test-worker",
      });
      expect(call(rpc, "fail_reference_video")).toBeUndefined();
    },
  );

  it("fails the video when the download fails", async () => {
    const { db, rpc } = fakeDb({
      row: { id: VIDEO, storage_path: `${WS}/${VIDEO}.mp4` },
      downloadError: { message: "missing" },
    });
    const outcome = await processNextReference(db, config);
    expect(outcome).toEqual({ status: "failed" });
    expect(call(rpc, "fail_reference_video")).toMatchObject({ p_video_id: VIDEO });
  });
});
