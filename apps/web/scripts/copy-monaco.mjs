// Copies Monaco's prebuilt AMD bundle into public/monaco/vs so the editor is
// served from our own origin (no third-party CDN at runtime). Runs before
// `dev` and `build`; the output is git-ignored.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
// The package's "exports" hide package.json, so resolve it from node_modules.
const pkgPath = join(root, "node_modules", "monaco-editor", "package.json");
const { version } = JSON.parse(readFileSync(pkgPath, "utf8"));
const source = join(dirname(pkgPath), "min", "vs");
const target = join(root, "public", "monaco", "vs");
const stamp = join(root, "public", "monaco", "VERSION");

if (existsSync(stamp) && readFileSync(stamp, "utf8").trim() === version && existsSync(target)) {
  console.log(`monaco-editor ${version} already in public/monaco`);
} else {
  rmSync(join(root, "public", "monaco"), { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(source, target, { recursive: true });
  writeFileSync(stamp, `${version}\n`);
  console.log(`Copied monaco-editor ${version} to public/monaco`);
}
