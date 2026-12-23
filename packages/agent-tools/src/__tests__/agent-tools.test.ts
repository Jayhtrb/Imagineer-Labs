import { describe, expect, it } from "vitest";
import { validateCliAnythingArgs } from "../cli-anything";
import { safeChildEnv, runProcess } from "../process";
import { bakuPlatform, BAKU_COMMANDS } from "../baku";

describe("agent-tools safety helpers", () => {
  it("accepts allowlisted CLI-Anything commands", () => {
    const args = validateCliAnythingArgs(
      ["--json", "scene", "new", "-o", "scene.json"],
      "/tmp/work",
    );
    expect(args[0]).toBe("--json");
  });

  it("rejects traversal, absolute paths outside the workspace and unknown groups", () => {
    expect(() => validateCliAnythingArgs(["scene", "../escape.json"], "/tmp/work")).toThrow(
      /traversal/i,
    );
    expect(() => validateCliAnythingArgs(["scene", "/etc/passwd"], "/tmp/work")).toThrow(
      /inside the agent workspace/i,
    );
    expect(() => validateCliAnythingArgs(["rm", "-rf", "x"], "/tmp/work")).toThrow(/allowlist/i);
  });

  it("does not inherit service-role or encryption secrets into child env", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-secret";
    process.env.CREDENTIALS_ENCRYPTION_KEYS = "k:secret";
    try {
      const env = safeChildEnv({ OPENAI_API_KEY: "provider-key" });
      expect(env.SUPABASE_SERVICE_ROLE_KEY).toBeUndefined();
      expect(env.CREDENTIALS_ENCRYPTION_KEYS).toBeUndefined();
      expect(env.OPENAI_API_KEY).toBe("provider-key");
    } finally {
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.CREDENTIALS_ENCRYPTION_KEYS;
    }
  });

  it("captures process output, exit code and enforces timeouts", async () => {
    const ok = await runProcess({
      command: process.execPath,
      args: ["-e", "process.stdout.write('hello')"],
      cwd: process.cwd(),
      env: safeChildEnv(),
      timeoutMs: 10_000,
    });
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout).toBe("hello");

    const slow = await runProcess({
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 5000)"],
      cwd: process.cwd(),
      env: safeChildEnv(),
      timeoutMs: 300,
    });
    expect(slow.timedOut).toBe(true);
  });

  it("allows Baku only on documented platforms and commands", () => {
    expect(BAKU_COMMANDS).toContain("render.frame");
    const host = bakuPlatform();
    if (host.supported) {
      expect(["linux-x64", "darwin-arm64", "windows-x64"]).toContain(host.label);
    } else {
      expect(host.label).not.toBe("");
    }
  });
});
