import { describe, expect, it } from "vitest";
import { getRenderEngine, listEngines } from "./engines";
import { RenderError } from "./errors";

describe("render engine registry", () => {
  it("exposes the native engine as available", () => {
    const native = getRenderEngine("native");
    expect(native).toBeDefined();
    expect(native!.available()).toEqual({ available: true });
  });

  it("keeps Motion Canvas registered but unavailable, with a concrete reason", () => {
    const engine = getRenderEngine("motion-canvas");
    expect(engine).toBeDefined();
    const status = engine!.available();
    expect(status.available).toBe(false);
    expect(status.reason).toMatch(/chromium/i);
  });

  it("refuses to render with an unavailable engine", async () => {
    const engine = getRenderEngine("motion-canvas")!;
    await expect(
      engine.render({ composition: {}, output: "/tmp/none.mp4" }),
    ).rejects.toBeInstanceOf(RenderError);
  });

  it("lists engines with their availability", () => {
    const list = listEngines();
    expect(list.map((entry) => entry.id)).toEqual(["native", "motion-canvas"]);
    expect(list[0]!.available).toBe(true);
    expect(list[1]!.available).toBe(false);
  });
});
