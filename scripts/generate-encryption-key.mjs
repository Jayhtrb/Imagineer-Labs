#!/usr/bin/env node
// Prints a new CREDENTIALS_ENCRYPTION_KEYS entry (32 random bytes, base64).
// Usage: pnpm generate:encryption-key [key-id]
import { randomBytes } from "node:crypto";

const id = process.argv[2] ?? `k${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`;
if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
  console.error("Key id must be 1-32 characters: letters, numbers, - or _.");
  process.exit(1);
}
console.log(`${id}:${randomBytes(32).toString("base64")}`);
