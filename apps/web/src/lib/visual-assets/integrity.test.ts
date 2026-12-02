import { describe, expect, it } from "vitest";
import {
  attest,
  attestationPayload,
  IntegrityConfigError,
  md5Hex,
  parseIntegrityKeys,
  requireIntegrityKey,
} from "./integrity";

// Same key and vectors as supabase/rls-tests/asset_integrity_rls.sql: if the
// server and database payloads ever diverge, one of the two suites fails.
const TEST_KEY = "test:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const WS = "33333333-3333-4333-8333-333333333333";

describe("attestations", () => {
  const key = parseIntegrityKeys(TEST_KEY)!;

  it("matches the database's payload and HMAC (upload vector)", () => {
    const file = {
      kind: "upload" as const,
      subjectId: "44444444-4444-4444-8444-444444444444",
      attemptId: null,
      workspaceId: WS,
      storagePath: `${WS}/uploads/44444444-4444-4444-8444-444444444444.jpg`,
      mimeType: "image/jpeg",
      byteSize: 1000,
      width: 640,
      height: 360,
      sha256: "c".repeat(64),
      md5: "d".repeat(32),
    };
    expect(attestationPayload(file).split("\n")).toHaveLength(12);
    expect(attest(file, key)).toBe(
      "test.38b51711867ef822664e9920d51824151a527ecfb4e65ee593b816bcf2f599d2",
    );
  });

  it("matches the database's payload and HMAC (generated vector)", () => {
    expect(
      attest(
        {
          kind: "generated",
          subjectId: "11111111-1111-4111-8111-111111111111",
          attemptId: "22222222-2222-4222-8222-222222222222",
          workspaceId: WS,
          storagePath: `${WS}/generated/11111111-1111-4111-8111-111111111111.png`,
          mimeType: "image/png",
          byteSize: 2048,
          width: 512,
          height: 288,
          sha256: "a".repeat(64),
          md5: "b".repeat(32),
        },
        key,
      ),
    ).toBe("test.7ff6c7c91a131168d0d4defd539bf719f4ba322070ab0c1fa96bc04723118355");
  });

  it("changes when any signed field changes", () => {
    const base = {
      kind: "upload" as const,
      subjectId: "44444444-4444-4444-8444-444444444444",
      attemptId: null,
      workspaceId: WS,
      storagePath: "p",
      mimeType: "image/png",
      byteSize: 1,
      width: 16,
      height: 16,
      sha256: "a".repeat(64),
      md5: "b".repeat(32),
    };
    const sig = attest(base, key);
    for (const change of [
      { width: 17 },
      { mimeType: "image/jpeg" },
      { md5: "c".repeat(32) },
      { kind: "generated" as const },
    ]) {
      expect(attest({ ...base, ...change }, key)).not.toBe(sig);
    }
  });
});

describe("key configuration", () => {
  it("uses the first key and validates the format", () => {
    expect(
      parseIntegrityKeys(`${TEST_KEY},old:${Buffer.alloc(32, 7).toString("base64")}`)?.id,
    ).toBe("test");
    expect(parseIntegrityKeys("")).toBeNull();
    expect(() => parseIntegrityKeys("nocolon")).toThrow(IntegrityConfigError);
    expect(() => parseIntegrityKeys(`k:${Buffer.alloc(16).toString("base64")}`)).toThrow(
      /32 bytes/,
    );
  });

  it("fails closed when not configured", () => {
    expect(() => requireIntegrityKey({} as NodeJS.ProcessEnv)).toThrow(/isn't configured/);
  });

  it("computes MD5 the way Storage's eTag does", () => {
    expect(md5Hex(new TextEncoder().encode("abc"))).toBe("900150983cd24fb0d6963f7d28e17f72");
  });
});
