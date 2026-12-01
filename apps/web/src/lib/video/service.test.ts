import { assertComposition, createDemoComposition } from "@imagineer/video-core";
import { describe, expect, it, vi } from "vitest";
import {
  buildTemplate,
  createComposition,
  getRenderDownloadUrl,
  requestRender,
  updateCompositionSettings,
  updateCompositionSpec,
  VideoError,
  type DB,
} from "./service";

const WS = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const COMP = "33333333-3333-4333-8333-333333333333";

type Handler = (
  table: string,
  op: string,
  payload?: unknown,
) => { data?: unknown; error?: unknown };

function fakeDb(
  handler: Handler = () => ({}),
  rpc: (name: string, args: unknown) => { data?: unknown; error?: unknown } = () => ({}),
) {
  const writes: { table: string; op: string; payload: unknown }[] = [];
  const signed: { path: string; options: unknown }[] = [];
  const db = {
    from(table: string) {
      let op = "select";
      let payload: unknown;
      const result = () => ({ data: null, error: null, ...handler(table, op, payload) });
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        order: () => b,
        limit: () => b,
        insert: (p: unknown) => (
          (op = "insert"),
          (payload = p),
          writes.push({ table, op, payload: p }),
          b
        ),
        update: (p: unknown) => (
          (op = "update"),
          (payload = p),
          writes.push({ table, op, payload: p }),
          b
        ),
        delete: () => ((op = "delete"), b),
        single: async () => result(),
        maybeSingle: async () => result(),
        then: (resolve: (v: unknown) => unknown) => resolve(result()),
      };
      return b;
    },
    rpc: vi.fn(async (name: string, args: unknown) => ({
      data: null,
      error: null,
      ...rpc(name, args),
    })),
    storage: {
      from: () => ({
        createSignedUrl: async (path: string, _ttl: number, options: unknown) => {
          signed.push({ path, options });
          return { data: { signedUrl: `https://storage.test/${path}?token=x` }, error: null };
        },
      }),
    },
  };
  return { db: db as unknown as DB, writes, signed };
}

const demoRow = () => {
  const spec = assertComposition(createDemoComposition());
  return {
    id: COMP,
    project_id: PROJECT,
    workspace_id: WS,
    name: spec.name,
    width: spec.width,
    height: spec.height,
    fps: spec.fps,
    duration_in_frames: 423,
    updated_at: "2026-12-01T00:00:00Z",
    spec,
  };
};

describe("templates", () => {
  it("builds valid demo and blank compositions at the requested settings", () => {
    const demo = buildTemplate("demo", "My demo", 1920, 1080, 60);
    expect(demo).toMatchObject({ name: "My demo", width: 1920, height: 1080, fps: 60 });
    expect(buildTemplate("blank", "Empty", 1080, 1920, 24).scenes).toHaveLength(1);
  });

  it("rejects invalid template settings with details", () => {
    const error = (() => {
      try {
        buildTemplate("demo", "Bad", 1281, 720, 30);
      } catch (e) {
        return e as VideoError;
      }
    })();
    expect(error).toBeInstanceOf(VideoError);
    expect(error?.details?.[0]?.message).toMatch(/even/);
  });
});

describe("compositions", () => {
  it("stores validated specs with denormalised columns", async () => {
    const { db, writes } = fakeDb((_t, op) => (op === "insert" ? { data: { id: COMP } } : {}));
    const id = await createComposition(db, {
      workspaceId: WS,
      projectId: PROJECT,
      name: "Demo",
      template: "demo",
      width: 1280,
      height: 720,
      fps: 30,
    });
    expect(id).toBe(COMP);
    expect(writes[0]?.payload).toMatchObject({
      workspace_id: WS,
      project_id: PROJECT,
      width: 1280,
      height: 720,
      fps: 30,
      duration_in_frames: 423,
      schema_version: 1,
    });
  });

  it("refuses invalid JSON and invalid specs before writing", async () => {
    const { db, writes } = fakeDb();
    await expect(updateCompositionSpec(db, COMP, "{ nope")).rejects.toThrow(/valid JSON/);
    await expect(
      updateCompositionSpec(db, COMP, JSON.stringify({ schemaVersion: 1, name: "x" })),
    ).rejects.toMatchObject({
      code: "invalid",
      details: expect.arrayContaining([expect.objectContaining({ path: "width" })]),
    });
    expect(writes).toHaveLength(0);
  });

  it("reports edits that RLS silently ignored", async () => {
    const { db } = fakeDb((_t, op) => (op === "update" ? { data: [] } : {}));
    const spec = JSON.stringify(createDemoComposition());
    await expect(updateCompositionSpec(db, COMP, spec)).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("applies settings through retime/resize/duration transforms", async () => {
    const { db, writes } = fakeDb((_t, op) =>
      op === "update" ? { data: [{ id: COMP }] } : { data: demoRow() },
    );
    const result = await updateCompositionSettings(db, {
      compositionId: COMP,
      name: "Vertical",
      width: 1080,
      height: 1920,
      fps: 60,
      sceneSeconds: { intro: 5 },
    });
    expect(result).toMatchObject({ name: "Vertical", width: 1080, height: 1920, fps: 60 });
    expect(result.scenes[0]!.durationInFrames).toBe(300);
    expect(writes[0]?.payload).toMatchObject({ width: 1080, height: 1920, fps: 60 });
  });
});

describe("renders", () => {
  it("maps the per-workspace concurrency limit to a friendly error", async () => {
    const { db } = fakeDb(
      () => ({ data: demoRow() }),
      () => ({ error: { code: "54000" } }),
    );
    await expect(requestRender(db, COMP)).rejects.toMatchObject({
      code: "limit",
      message: expect.stringMatching(/3 renders/),
    });
  });

  it("signs short-lived URLs only for finished renders, per output kind", async () => {
    const ok = fakeDb(() => ({
      data: {
        output_path: `${WS}/job.mp4`,
        composition_name: 'Launch "v2" / final',
        status: "succeeded",
      },
    }));
    expect(await getRenderDownloadUrl(ok.db, "job", "mp4")).toContain(`${WS}/job.mp4`);
    expect(await getRenderDownloadUrl(ok.db, "job", "subtitles")).toContain(`${WS}/job.vtt`);
    expect(ok.signed[0]?.options).toEqual({ download: "Launch v2  final.mp4" });

    const pending = fakeDb(() => ({
      data: { output_path: null, composition_name: "x", status: "rendering" },
    }));
    expect(await getRenderDownloadUrl(pending.db, "job", "mp4")).toBeNull();
  });
});
