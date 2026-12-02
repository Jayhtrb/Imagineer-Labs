#!/usr/bin/env node
// Creates an asset integrity key (32 random bytes) for ASSET_INTEGRITY_KEYS and
// the matching database row in private.asset_integrity_keys. Both sides need
// the same id/secret, or no image can ever be marked ready (fail closed).
//
//   pnpm asset-integrity-key              print the env line and the SQL
//   pnpm asset-integrity-key --apply-local    also register it in the local
//       Supabase database (DATABASE_URL or the default local URL) and append it
//       to apps/web/.env.local if that file has no ASSET_INTEGRITY_KEYS yet.
//
// The secret is printed only to your terminal. Never commit it.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const apply = args.includes("--apply-local");
const id =
  args.find((a) => !a.startsWith("--")) ??
  `k${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`;
if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
  console.error("Key id must be 1-32 characters: letters, numbers, - or _.");
  process.exit(1);
}
const secret = randomBytes(32).toString("base64");
const sql = `insert into private.asset_integrity_keys (key_id, secret) values ('${id}', decode('${secret}', 'base64'));`;

if (!apply) {
  console.log(
    `# Web server environment (server-only; never NEXT_PUBLIC_):\nASSET_INTEGRITY_KEYS=${id}:${secret}\n`,
  );
  console.log(`-- Database (run as the postgres/service role, e.g. Supabase SQL editor):\n${sql}`);
  process.exit(0);
}

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const envFile = join(root, "apps", "web", ".env.local");
if (existsSync(envFile) && /^ASSET_INTEGRITY_KEYS=.+/m.test(readFileSync(envFile, "utf8"))) {
  console.error(
    `${envFile} already has ASSET_INTEGRITY_KEYS — not replacing it. Rotate by hand (see docs/VISUAL_ASSETS.md).`,
  );
  process.exit(1);
}
const db = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
execFileSync("psql", [db, "-v", "ON_ERROR_STOP=1", "-q", "-c", sql], {
  stdio: ["ignore", "inherit", "inherit"],
});
appendFileSync(
  envFile,
  `\n# Asset integrity key (local development only)\nASSET_INTEGRITY_KEYS=${id}:${secret}\n`,
);
console.log(
  `Registered integrity key "${id}" in the local database and added it to apps/web/.env.local.`,
);
