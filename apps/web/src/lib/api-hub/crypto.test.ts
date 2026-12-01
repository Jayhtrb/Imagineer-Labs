import { describe, expect, it } from "vitest";
import {
  CredentialCryptoError,
  decryptSecret,
  encryptSecret,
  generateEncryptionKey,
  parseKeyRing,
} from "./crypto";

const binding = {
  workspaceId: "11111111-1111-4111-8111-111111111111",
  credentialId: "22222222-2222-4222-8222-222222222222",
};

describe("credential crypto", () => {
  const ring = parseKeyRing(`v2:${generateEncryptionKey()},v1:${generateEncryptionKey()}`)!;

  it("round-trips and never stores plaintext", () => {
    const secret = "sk-live-super-secret-value-1234";
    const encrypted = encryptSecret(secret, binding, ring);
    expect(encrypted.keyId).toBe("v2");
    expect(encrypted.ciphertext).not.toContain(secret);
    expect(Buffer.from(encrypted.ciphertext, "base64").toString("utf8")).not.toContain(secret);
    expect(decryptSecret(encrypted, binding, ring)).toBe(secret);
  });

  it("uses a fresh IV for every encryption", () => {
    const a = encryptSecret("same", binding, ring);
    const b = encryptSecret("same", binding, ring);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("binds ciphertext to its workspace and credential", () => {
    const encrypted = encryptSecret("secret-value", binding, ring);
    expect(() =>
      decryptSecret(
        encrypted,
        { ...binding, workspaceId: "33333333-3333-4333-8333-333333333333" },
        ring,
      ),
    ).toThrow(CredentialCryptoError);
    expect(() =>
      decryptSecret(
        encrypted,
        { ...binding, credentialId: "44444444-4444-4444-8444-444444444444" },
        ring,
      ),
    ).toThrow(CredentialCryptoError);
  });

  it("detects tampering", () => {
    const encrypted = encryptSecret("secret-value", binding, ring);
    const bytes = Buffer.from(encrypted.ciphertext, "base64");
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptSecret({ ...encrypted, ciphertext: bytes.toString("base64") }, binding, ring),
    ).toThrow(CredentialCryptoError);
  });

  it("decrypts with older keys after rotation", () => {
    const oldKey = generateEncryptionKey();
    const before = parseKeyRing(`v1:${oldKey}`)!;
    const encrypted = encryptSecret("rotate-me", binding, before);
    const after = parseKeyRing(`v2:${generateEncryptionKey()},v1:${oldKey}`)!;
    expect(decryptSecret(encrypted, binding, after)).toBe("rotate-me");
    expect(() =>
      decryptSecret(encrypted, binding, parseKeyRing(`v3:${generateEncryptionKey()}`)!),
    ).toThrow(/not configured/);
  });

  it("validates the key ring", () => {
    expect(parseKeyRing(undefined)).toBeNull();
    expect(parseKeyRing("  ")).toBeNull();
    expect(() => parseKeyRing("nocolon")).toThrow(CredentialCryptoError);
    expect(() => parseKeyRing(`v1:${Buffer.alloc(16).toString("base64")}`)).toThrow(/32 bytes/);
    expect(() =>
      parseKeyRing(`v1:${generateEncryptionKey()},v1:${generateEncryptionKey()}`),
    ).toThrow(/Duplicate/);
  });
});
