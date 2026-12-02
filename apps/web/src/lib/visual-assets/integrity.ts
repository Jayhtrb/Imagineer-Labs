import "server-only";

import { createHash, createHmac } from "node:crypto";

/**
 * Asset integrity attestations.
 *
 * The database can check what Storage measured about a file (size, MD5 eTag)
 * but it can't parse an image. Only this server validates the actual bytes.
 * After it reads a stored file back and validates it, it signs an HMAC over
 * every registered field with a server-only key; the database recomputes it
 * with the same key (`private.asset_integrity_keys`) before marking anything
 * ready. A client calling the RPCs directly has no key, so it can't register
 * fabricated metadata.
 *
 * Configure with ASSET_INTEGRITY_KEYS="id:base64(32 bytes)[,older…]"; the
 * first entry signs. The same id/secret must be registered in the database.
 */

const KEY_BYTES = 32;

export class IntegrityConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrityConfigError";
  }
}

export interface IntegrityKey {
  id: string;
  secret: Buffer;
}

export function parseIntegrityKeys(raw: string | undefined): IntegrityKey | null {
  if (!raw?.trim()) return null;
  const first = raw
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean)[0];
  if (!first) return null;
  const sep = first.indexOf(":");
  const id = first.slice(0, sep);
  if (sep < 1 || !/^[A-Za-z0-9_-]{1,32}$/.test(id))
    throw new IntegrityConfigError("ASSET_INTEGRITY_KEYS entries must look like id:base64key.");
  const secret = Buffer.from(first.slice(sep + 1), "base64");
  if (secret.length !== KEY_BYTES)
    throw new IntegrityConfigError(
      `Integrity key "${id}" must be ${KEY_BYTES} bytes (base64-encoded).`,
    );
  return { id, secret };
}

/** The signing key, or a clear error — uploads and generation fail closed without one. */
export function requireIntegrityKey(env: NodeJS.ProcessEnv = process.env): IntegrityKey {
  const key = parseIntegrityKeys(env.ASSET_INTEGRITY_KEYS);
  if (!key)
    throw new IntegrityConfigError(
      "Asset integrity isn't configured (ASSET_INTEGRITY_KEYS). Images can't be stored until it is.",
    );
  return key;
}

export interface AttestedFile {
  kind: "upload" | "generated";
  subjectId: string;
  attemptId: string | null;
  workspaceId: string;
  storagePath: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  sha256: string;
  md5: string;
}

/** Must match `private.asset_attestation_payload` byte for byte. */
export function attestationPayload(f: AttestedFile): string {
  return [
    "imagineer-asset-integrity-v1",
    f.kind,
    f.subjectId,
    f.attemptId ?? "-",
    f.workspaceId,
    f.storagePath,
    f.mimeType,
    String(f.byteSize),
    String(f.width),
    String(f.height),
    f.sha256,
    f.md5,
  ].join("\n");
}

/** `<keyId>.<hex HMAC-SHA256>` over the canonical payload. */
export function attest(file: AttestedFile, key: IntegrityKey): string {
  return `${key.id}.${createHmac("sha256", key.secret).update(attestationPayload(file), "utf8").digest("hex")}`;
}

export function md5Hex(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
