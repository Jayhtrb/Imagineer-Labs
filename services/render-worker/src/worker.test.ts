import { spawnSync } from "node:child_process";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "./config";
import { wavFromPcm16 } from "@imagineer/video-core";
import { outputPaths, processNextJob, voiceResolverFor } from "./worker";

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
  takes = {} as Record<
    string,
    { workspace_id: string; status: string; storage_path: string | null }
  >,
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
  const downloads: string[] = [];
  const probeUpdates: Record<string, unknown>[] = [];
  const db = {
    rpc,
    from: (table: string) => {
      if (table === "render_jobs") {
        return {
          update: (patch: Record<string, unknown>) => {
            probeUpdates.push(patch);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      expect(table).toBe("voice_generations");
      let id = "";
      const b = {
        select: () => b,
        eq: (_col: string, value: string) => ((id = value), b),
        maybeSingle: async () => ({ data: takes[id] ?? null, error: null }),
      };
      return b;
    },
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          expect(bucket).toBe("voice");
          downloads.push(path);
          return { data: new Blob([wavFromPcm16(new Uint8Array(4800), 24_000)]), error: null };
        },
        upload: async (path: string, body: Buffer | string, options: { contentType: string }) => {
          // Wave 1.4: QA stills are uploaded to the browser-renders bucket.
          // They are not part of this test's outputs, so accept them silently.
          if (bucket === "browser-renders") return { error: null };
          expect(bucket).toBe("renders");
          uploads.push({ path, contentType: options.contentType, bytes: Buffer.byteLength(body) });
          return { error: uploadError };
        },
      }),
    },
  };
  return { db: db as unknown as SupabaseClient, rpc, uploads, downloads, probeUpdates };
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
    // Real render + audio/visual integrity probes + QA still extraction.
    20_000,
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

  it.skipIf(!hasFfmpeg)(
    "stops when the job is canceled mid-render",
    async () => {
      const { db, rpc, uploads } = fakeDb({ heartbeat: false });
      const outcome = await processNextJob(db, config);
      expect(outcome).toEqual({ status: "canceled", jobId: JOB });
      expect(uploads).toHaveLength(0);
      expect(call(rpc, "complete_render_job")).toBeUndefined();
      expect(call(rpc, "fail_render_job")).toBeUndefined();
    },
    20_000,
  );

  it.skipIf(!hasFfmpeg)(
    "retries transient failures such as uploads",
    async () => {
      const { db, rpc } = fakeDb({ uploadError: { message: "storage unavailable" } });
      const outcome = await processNextJob(db, config);
      expect(outcome).toMatchObject({ status: "failed", retried: true });
      expect(call(rpc, "fail_render_job")).toMatchObject({
        p_retry: true,
        p_error: expect.stringMatching(/storage unavailable/),
      });
    },
    20_000,
  );

  it.skipIf(!hasFfmpeg)(
    "renders compositions with voice takes from the job's workspace",
    async () => {
      const GEN = "33333333-3333-4333-8333-333333333333";
      const voiced = {
        ...spec,
        assets: { line: { kind: "voice", generationId: GEN, durationMs: 100 } },
        audio: [{ id: "vo", assetId: "line", role: "voiceover", sceneId: "a", startFrame: 2 }],
      };
      const { db, downloads } = fakeDb({
        job: { id: JOB, workspace_id: WS, spec: voiced, attempts: 1 },
        takes: {
          [GEN]: { workspace_id: WS, status: "succeeded", storage_path: `${WS}/seg/${GEN}.wav` },
        },
      });
      expect(await processNextJob(db, config)).toMatchObject({ status: "succeeded" });
      expect(downloads).toEqual([`${WS}/seg/${GEN}.wav`]);
    },
    20_000,
  );

  it("refuses voice takes from another workspace without retrying", async () => {
    const GEN = "44444444-4444-4444-8444-444444444444";
    const resolver = voiceResolverFor(
      fakeDb({
        takes: {
          [GEN]: {
            workspace_id: "99999999-9999-4999-8999-999999999999",
            status: "succeeded",
            storage_path: "x",
          },
        },
      }).db,
      WS,
    );
    await expect(resolver({ generationId: GEN })).rejects.toThrow(
      /not available to this workspace/,
    );

    const voiced = {
      ...spec,
      assets: { line: { kind: "voice", generationId: GEN, durationMs: 100 } },
      audio: [{ id: "vo", assetId: "line", role: "voiceover" }],
    };
    const { db, rpc, downloads } = fakeDb({
      job: { id: JOB, workspace_id: WS, spec: voiced, attempts: 1 },
      takes: {
        [GEN]: {
          workspace_id: "99999999-9999-4999-8999-999999999999",
          status: "succeeded",
          storage_path: "other/x.wav",
        },
      },
    });
    expect(await processNextJob(db, config)).toMatchObject({ status: "failed", retried: false });
    expect(call(rpc, "fail_render_job")).toMatchObject({ p_retry: false });
    expect(downloads).toEqual([]);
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
