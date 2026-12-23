import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertRigby2dArgsInsideWorkspace,
  buildDefaultRigby2dCharacter,
  rigby2dStatus,
  runRigby2d,
} from "../index";

describe("Rigby2D adapter", () => {
  it("blocks paths that escape the isolated workspace", () => {
    expect(() =>
      assertRigby2dArgsInsideWorkspace(["nova.rigby", "exports/"], "/tmp/ws"),
    ).not.toThrow();
    expect(() => assertRigby2dArgsInsideWorkspace(["/etc/passwd"], "/tmp/ws")).toThrow(/escapes/);
    expect(() => assertRigby2dArgsInsideWorkspace(["../../secret.rigby"], "/tmp/ws")).toThrow(
      /escapes/,
    );
    expect(() => assertRigby2dArgsInsideWorkspace(["https://example.com/x"], "/tmp/ws")).toThrow(
      /URLs/,
    );
  });

  it("generates an original character work file and runs the vendored CLI", async () => {
    const status = await rigby2dStatus();
    expect(status.available).toBe(true);
    expect(status.license).toContain("MIT OR Apache-2.0");

    const built = buildDefaultRigby2dCharacter({ name: "unit-nova" });
    // ZIP local file header.
    expect(built.bytes[0]).toBe(0x50);
    expect(built.bytes[1]).toBe(0x4b);
    expect(built.images).toEqual(["body", "head", "arm", "leg"]);
    expect((built.doc.bones as unknown[]).length).toBe(7);
    expect((built.doc.animations as Array<{ name: string }>).map((a) => a.name)).toEqual([
      "idle",
      "wave",
    ]);

    const dir = await mkdtemp(join(tmpdir(), "rigby2d-test-"));
    try {
      await writeFile(join(dir, "unit-nova.rigby"), built.bytes);
      const inspected = await runRigby2d({
        command: "inspect",
        args: ["unit-nova.rigby", "--json"],
        workDir: dir,
      });
      expect(inspected.exitCode).toBe(0);
      expect((inspected.parsedJson as { name?: string }).name).toBe("unit-nova");

      const validated = await runRigby2d({
        command: "validate",
        args: ["unit-nova.rigby", "--json"],
        workDir: dir,
      });
      expect(validated.exitCode).toBe(0);
      expect((validated.parsedJson as { valid?: boolean }).valid).toBe(true);

      const exported = await runRigby2d({
        command: "export",
        args: [
          "unit-nova.rigby",
          "--format",
          "spritesheet",
          "--animation",
          "idle",
          "--out",
          "exports",
          "--fps",
          "10",
        ],
        workDir: dir,
      });
      expect(exported.exitCode).toBe(0);
      expect(exported.stdout).toContain("frame(s)");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
