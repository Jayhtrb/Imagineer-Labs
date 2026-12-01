import { spawnSync } from "node:child_process";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "./config";
import { outputPaths, processNextJob } from "./worker";

const WS = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

const spec = {
  schemaVersion: 1,
  name: "Worker test",
  width: 96,
  height: 54,
  fps: 10,
  subtitles: [{ startFrame: 0, endFrame: 5, text: "Hi" }],
  scenes: [
    {
      id: "a",
      durationInFrames: 30,
      background: "#ff6b1a",
      layers: [{ id: "t", type: "text", text: "Hi", x: 48, y: 27, fontSize: 16 }],
    },
  ],
};

function fakeDb({
  job = { id: JOB, workspace_id: WS, spec, attempts: 1 } as Record<string, unknown> | null,
  heartbeat = true,
  uploadError = null as { message: string } | null,
} = {}) {
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    void args;
    switch (name) {
      case "claim_render_job":
        return { data: job ? [job] : [], error: null };
      case "update_render_job_progress":
        return { data: heartbeat, error: null };
      case "complete_render_job":
      case "fail_render_job":
        return { data: true, error: null };
      default:
        throw new Error(`unexpected rpc ${name}`);
    }
  });
  const uploads: { path: string; contentType: string; bytes: number }[] = [];
  const db = {
    rpc,
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, body: Buffer | string, options: { contentType: string }) => {
          expect(bucket).toBe("renders");
          uploads.push({ path, contentType: options.contentType, bytes: Buffer.byteLength(body) });
          return { error: uploadError };
        },
      }),
    },
  };
  return { db: db as unknown as SupabaseClient, rpc, uploads };
}

const config = { workerId: "test-worker", staleSeconds: 900, assetHosts: [] };
const call = (rpc: ReturnType<typeof fakeDb>["rpc"], name: string) =>
  rpc.mock.calls.find(([n]) => n === name)?.[1] as Record<string, unknown> | undefined;

describe("render worker", () => {
  it("is idle when the queue is empty", async () => {
    const { db } = fakeDb({ job: null });
    await expect(processNextJob(db, config)).resolves.toEqual({ status: "idle" });
  });

  it.skipIf(!hasFfmpeg)(
    "renders, uploads under the workspace folder and completes the job",
    async () => {
      const { db, rpc, uploads } = fakeDb();
      const outcome = await processNextJob(db, config);

      expect(outcome).toEqual({ status: "succeeded", jobId: JOB, outputPath: `${WS}/${JOB}.mp4` });
      expect(uploads.map((u) => [u.path, u.contentType])).toEqual([
        [`${WS}/${JOB}.mp4`, "video/mp4"],
        [`${WS}/${JOB}.png`, "image/png"],
        [`${WS}/${JOB}.vtt`, "text/vtt"],
      ]);
      expect(uploads.every((u) => u.path.startsWith(`${WS}/`))).toBe(true);
      expect(call(rpc, "update_render_job_progress")).toMatchObject({
        p_job_id: JOB,
        p_worker_id: "test-worker",
      });
      expect(call(rpc, "complete_render_job")).toMatchObject({
        p_job_id: JOB,
        p_output_path: `${WS}/${JOB}.mp4`,
        p_output_bytes: uploads[0]!.bytes,
      });
    },
  );

  it("fails invalid compositions permanently without retrying", async () => {
    const { db, rpc, uploads } = fakeDb({
      job: { id: JOB, workspace_id: WS, spec: { ...spec, width: 97 }, attempts: 1 },
    });
    const outcome = await processNextJob(db, config);
    expect(outcome).toMatchObject({ status: "failed", retried: false });
    expect(call(rpc, "fail_render_job")).toMatchObject({
      p_retry: false,
      p_error: expect.stringMatching(/even/),
    });
    expect(uploads).toHaveLength(0);
  });

  it.skipIf(!hasFfmpeg)("stops when the job is canceled mid-render", async () => {
    const { db, rpc, uploads } = fakeDb({ heartbeat: false });
    const outcome = await processNextJob(db, config);
    expect(outcome).toEqual({ status: "canceled", jobId: JOB });
    expect(uploads).toHaveLength(0);
    expect(call(rpc, "complete_render_job")).toBeUndefined();
    expect(call(rpc, "fail_render_job")).toBeUndefined();
  });

  it.skipIf(!hasFfmpeg)("retries transient failures such as uploads", async () => {
    const { db, rpc } = fakeDb({ uploadError: { message: "storage unavailable" } });
    const outcome = await processNextJob(db, config);
    expect(outcome).toMatchObject({ status: "failed", retried: true });
    expect(call(rpc, "fail_render_job")).toMatchObject({
      p_retry: true,
      p_error: expect.stringMatching(/storage unavailable/),
    });
  });

  it("names outputs by workspace and job", () => {
    expect(outputPaths({ id: "j", workspace_id: "w" })).toEqual({
      video: "w/j.mp4",
      poster: "w/j.png",
      subtitles: "w/j.vtt",
    });
  });
});

describe("config", () => {
  it("requires Supabase credentials", () => {
    expect(() => loadConfig({})).toThrow(/SUPABASE_URL/);
  });

  it("parses options with safe defaults", () => {
    const c = loadConfig({
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_SERVICE_ROLE_KEY: "x".repeat(40),
      RENDER_ASSET_HOSTS: "cdn.example.com, media.example.com",
    });
    expect(c.pollIntervalMs).toBe(3000);
    expect(c.assetHosts).toEqual(["cdn.example.com", "media.example.com"]);
    expect(c.workerId).toMatch(/^[A-Za-z0-9._-]+-\d+$/);
  });
});
