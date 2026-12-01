import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Envelope-free AES-256-GCM encryption for provider API keys.
 *
 * - The key ring comes from `CREDENTIALS_ENCRYPTION_KEYS` (server-only env),
 *   formatted `id:base64key[,id:base64key…]`. The first entry encrypts; all
 *   entries can decrypt, which allows key rotation.
 * - Each ciphertext is bound (AAD) to its workspace and credential id, so a
 *   ciphertext copied to another row or tenant fails authentication.
 */

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const AAD_PREFIX = "imagineer:api-credential:v1";

export interface EncryptionKey {
  id: string;
  key: Buffer;
}

export interface KeyRing {
  active: EncryptionKey;
  byId: Map<string, Buffer>;
}

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyId: string;
}

export interface SecretBinding {
  workspaceId: string;
  credentialId: string;
}

export class CredentialCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialCryptoError";
  }
}

export function parseKeyRing(raw: string | undefined): KeyRing | null {
  if (!raw?.trim()) return null;
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const byId = new Map<string, Buffer>();
  let active: EncryptionKey | null = null;

  for (const entry of entries) {
    const separator = entry.indexOf(":");
    const id = entry.slice(0, separator);
    const encoded = entry.slice(separator + 1);
    if (separator < 1 || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
      throw new CredentialCryptoError(
        "CREDENTIALS_ENCRYPTION_KEYS entries must look like id:base64key.",
      );
    }
    const key = Buffer.from(encoded, "base64");
    if (key.length !== KEY_BYTES) {
      throw new CredentialCryptoError(
        `Encryption key "${id}" must be ${KEY_BYTES} bytes (base64-encoded).`,
      );
    }
    if (byId.has(id)) throw new CredentialCryptoError(`Duplicate encryption key id "${id}".`);
    byId.set(id, key);
    active ??= { id, key };
  }

  return active ? { active, byId } : null;
}

let cachedRing: { raw: string | undefined; ring: KeyRing | null } | null = null;

/** Key ring from the environment, or `null` when credential storage is not configured. */
export function getKeyRing(): KeyRing | null {
  const raw = process.env.CREDENTIALS_ENCRYPTION_KEYS;
  if (!cachedRing || cachedRing.raw !== raw) cachedRing = { raw, ring: parseKeyRing(raw) };
  return cachedRing.ring;
}

export function isCredentialEncryptionConfigured(): boolean {
  try {
    return getKeyRing() !== null;
  } catch {
    return false;
  }
}

function aad({ workspaceId, credentialId }: SecretBinding): Buffer {
  return Buffer.from(`${AAD_PREFIX}:${workspaceId}:${credentialId}`, "utf8");
}

export function encryptSecret(
  plaintext: string,
  binding: SecretBinding,
  ring: KeyRing,
): EncryptedSecret {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, ring.active.key, iv);
  cipher.setAAD(aad(binding));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    keyId: ring.active.id,
  };
}

export function decryptSecret(
  secret: EncryptedSecret,
  binding: SecretBinding,
  ring: KeyRing,
): string {
  const key = ring.byId.get(secret.keyId);
  if (!key) {
    throw new CredentialCryptoError(
      `Encryption key "${secret.keyId}" is not configured on this server.`,
    );
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(secret.iv, "base64"));
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(Buffer.from(secret.authTag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(secret.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new CredentialCryptoError("Stored credential could not be decrypted.");
  }
}

/** Generates a new key-ring entry value, e.g. for `scripts/generate-encryption-key`. */
export function generateEncryptionKey(): string {
  return randomBytes(KEY_BYTES).toString("base64");
}
