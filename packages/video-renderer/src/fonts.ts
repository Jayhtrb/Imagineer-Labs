import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "fonts");

/** Bundled Inter weights (OFL-1.1), so renders are identical on every worker. */
export const BUNDLED_FONTS = ["Regular", "Medium", "SemiBold", "Bold", "ExtraBold"].map((weight) =>
  join(FONT_DIR, `Inter-${weight}.otf`),
);

export function resolveFontFiles(extra: string[] = []): string[] {
  const files = [...BUNDLED_FONTS, ...extra];
  const missing = files.filter((file) => !existsSync(file));
  if (missing.length) throw new Error(`Font files not found: ${missing.join(", ")}`);
  return files;
}
