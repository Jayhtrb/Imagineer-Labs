import { describe, expect, it } from "vitest";
import { hasFfmpeg, probeMedia } from "./probe";

describe("browser renderer media probe", () => {
  it("rejects a missing or unprobeable file", async () => {
    await expect(
      probeMedia("/tmp/definitely-missing-wave1-render.mp4", "ffprobe"),
    ).rejects.toThrow();
  });

  it("reports whether ffprobe is installed", async () => {
    expect(typeof (await hasFfmpeg("ffprobe"))).toBe("boolean");
  });
});
