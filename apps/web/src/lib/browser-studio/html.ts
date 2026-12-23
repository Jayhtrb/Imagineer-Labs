/**
 * Browser Studio document builder.
 *
 * Pure module (no "server-only") so it can be imported by Vitest and client
 * helpers. Produces one self-contained HTML document that runs unchanged:
 *   - inside the sandboxed live-preview iframe (`spec.preview === true`), and
 *   - inside the frame-by-frame Playwright browser renderer
 *     (`imagineer:frame` events, `spec.preview` false/undefined).
 *
 * Document order is part of the contract:
 *   CSP + base CSS -> __STUDIO_SPEC__ -> STUDIO runtime -> package runtimes
 *   (GSAP, Three, React, PixiJS, Anime.js) -> user CSS -> user HTML snippet -> user JS ->
 *   `__STUDIO_START__(); __IMAGINEER_READY__ = true;`.
 */
import { GSAP_JS } from "../production/creative-engines/vendor/gsap-runtime";
import { ANIME_RUNTIME_JS } from "./vendor/anime-runtime";
import { PIXI_RUNTIME_JS } from "./vendor/pixi-runtime";
import { REACT_RUNTIME_JS } from "./vendor/react-runtime";
import { THREE_RUNTIME_JS } from "./vendor/three-runtime";
import { STUDIO_RUNTIME_JS } from "./runtime-source";

export interface BrowserStudioFiles {
  /** Body markup snippet (no <html>/<head>/<body> wrapper, no external scripts/links). */
  html: string;
  /** Scene CSS (inlined after the runtime; @import and external URLs are rejected). */
  css: string;
  /** Classic inline script using window.STUDIO (no import/export, no network). */
  js: string;
}

export type StudioPackage = "gsap" | "three" | "react" | "pixi" | "anime";

export interface BrowserStudioSpec {
  title: string;
  subtitle?: string;
  /** Scene length in seconds, e.g. 6. Timings should scale with this. */
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  /** Vendored in-page libraries the scene is allowed to use. */
  packages: StudioPackage[];
  /** true => live rAF preview loop; false/undefined => deterministic imagineer:frame mode. */
  preview?: boolean;
  /** Optional template/AI content payload, embedded inertly in the document. */
  data?: Record<string, unknown>;
}

export interface BrowserStudioBuildResult {
  html: string;
  htmlBytes: number;
  packages: StudioPackage[];
}

/** Allowlisted in-page runtimes, in canonical injection order. */
export const BROWSER_STUDIO_PACKAGES: readonly StudioPackage[] = [
  "gsap",
  "three",
  "react",
  "pixi",
  "anime",
];

export const BROWSER_STUDIO_LIMITS = {
  /** Combined html + css + js input cap (6 MB). */
  maxFilesBytes: 6 * 1024 * 1024,
  /** Final document cap, kept under scene-core's 10 MB browser scene limit. */
  maxHtmlBytes: 9.5 * 1024 * 1024,
  maxTitleChars: 200,
  maxSubtitleChars: 400,
  minWidth: 16,
  maxWidth: 7680,
  minHeight: 16,
  maxHeight: 4320,
  minFps: 1,
  maxFps: 120,
  maxDurationSeconds: 3600,
} as const;

/** Locked-down CSP: inline code/styles only, data:/blob: media, zero network. */
export const STUDIO_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'";

const BASE_CSS =
  "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#07080d;color:#fff}" +
  "*,*::before,*::after{box-sizing:border-box}canvas{display:block}";

// ─── Content safety patterns ────────────────────────────────────────────────
// External references are rejected outright (CSP blocks them again at runtime).
// data: and blob: URLs stay allowed for inline assets.
const EXTERNAL_SCHEME_RE = /\b(?:https?|ftp|wss?):\/\//i;
/**
 * Standard XML namespace identifiers are strings, not network references; the
 * DOM requires them for createElementNS (SVG/XLINK). They are safe under the
 * locked-down CSP and are removed before the external-URL scheme check.
 */
const ALLOWED_XML_NAMESPACE_RE =
  /https?:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml|XML\/1998\/namespace)(?=["'`)\s,;\]]|$)/gi;
const PROTOCOL_RELATIVE_RE =
  /(["'`(]\s*\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+)|(?:\b(?:src|href|action|poster|data|srcset|formaction|background|xlink:href)\s*=\s*["']?\s*\/\/)|(?:url\(\s*["']?\s*\/\/)/i;
const SCRIPT_SRC_TAG_RE = /<script\b[^>]*\bsrc\s*=/i;
const LINK_TAG_RE = /<link\b/i;
const EMBED_TAG_RE = /<(?:iframe|frame|object|embed|base)\b/i;
const HTML_WRAPPER_RE = /<!doctype\b|<\/?\s*(?:html|head|body)\b/i;
const JAVASCRIPT_SCHEME_RE = /\bjavascript\s*:/i;
const CSS_IMPORT_RE = /@import\b/i;
const JS_IMPORT_RE = /(?:^|[;\n\r{}])\s*import\s+(?:[\w$*{},\s]+\s+from\s+)?["'`]/m;
const JS_DYNAMIC_IMPORT_RE = /\bimport\s*\(/;
const JS_EXPORT_RE =
  /(?:^|[;\n\r{}])\s*export\s+(?:default\b|const\b|let\b|var\b|function\b|class\b|async\b|\{|\*)/m;
const JS_IMPORT_META_RE = /\bimport\.meta\b/;

type FileKey = "html" | "css" | "js";

function fail(message: string): never {
  throw new Error(`Browser Studio: ${message}`);
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** JSON that is safe to place inside an inline <script> (no `</script>` break-out). */
function inlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Keeps an embedded classic script from being terminated by a literal `</script>`. */
function embedScript(js: string): string {
  return js.replace(/<\/script/gi, "<\\/script");
}

/** Keeps embedded CSS from being terminated by a literal `</style>`. */
function embedStyle(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

/**
 * Removes comments before URL screening without touching string literals.
 * A URL mentioned in a comment is not a reference and cannot fetch anything
 * (the locked-down CSP also blocks network); a URL inside a string/code is
 * still rejected. This avoids false rejections when an AI-authored scene
 * explains "no external URLs" in a comment.
 */
function stripCommentsForUrlCheck(text: string, file: FileKey): string {
  if (file === "html") {
    return text.replace(/<!--[\s\S]*?-->/g, (comment) => " ".repeat(comment.length));
  }
  if (file === "css") {
    return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => " ".repeat(comment.length));
  }
  let out = "";
  let state: "code" | "single" | "double" | "template" | "line" | "block" = "code";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (state === "code") {
      if (ch === "'") {
        state = "single";
        out += ch;
      } else if (ch === '"') {
        state = "double";
        out += ch;
      } else if (ch === "`") {
        state = "template";
        out += ch;
      } else if (ch === "/" && next === "/") {
        state = "line";
        out += "  ";
        i += 1;
      } else if (ch === "/" && next === "*") {
        state = "block";
        out += "  ";
        i += 1;
      } else out += ch;
    } else if (state === "line") {
      if (ch === "\n") {
        state = "code";
        out += "\n";
      } else out += " ";
    } else if (state === "block") {
      if (ch === "*" && next === "/") {
        state = "code";
        out += "  ";
        i += 1;
      } else out += ch === "\n" ? "\n" : " ";
    } else if (state === "single" || state === "double") {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 1;
      } else if ((state === "single" && ch === "'") || (state === "double" && ch === '"'))
        state = "code";
    } else {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 1;
      } else if (ch === "`") state = "code";
    }
  }
  return out;
}

function assertNoExternalUrl(text: string, file: FileKey): void {
  const withoutComments = stripCommentsForUrlCheck(text, file);
  const scrubbed = withoutComments.replace(ALLOWED_XML_NAMESPACE_RE, "");
  const scheme = EXTERNAL_SCHEME_RE.exec(scrubbed);
  if (scheme) {
    fail(
      `files.${file} references an external URL scheme. Only inline content and data:/blob: URLs are allowed (the standard SVG/XML namespace identifier is exempt).`,
    );
  }
  if (PROTOCOL_RELATIVE_RE.test(scrubbed)) {
    fail(
      `files.${file} references a protocol-relative URL ("//..."). Only inline content and data:/blob: URLs are allowed.`,
    );
  }
}

function assertHtmlSafe(html: string): void {
  if (HTML_WRAPPER_RE.test(html)) {
    fail(
      "files.html must be a body markup snippet without <!doctype>, <html>, <head> or <body> tags; the builder adds the document wrapper.",
    );
  }
  if (SCRIPT_SRC_TAG_RE.test(html)) {
    fail("files.html must not contain <script src=...> tags. Inline the code in files.js instead.");
  }
  if (LINK_TAG_RE.test(html)) {
    fail(
      "files.html must not contain <link> tags. Inline styles in files.css and scripts in files.js instead.",
    );
  }
  if (EMBED_TAG_RE.test(html)) {
    fail("files.html must not contain <iframe>, <frame>, <object>, <embed> or <base> tags.");
  }
  if (JAVASCRIPT_SCHEME_RE.test(html)) {
    fail("files.html must not contain javascript: URLs.");
  }
  if (CSS_IMPORT_RE.test(html)) {
    fail("files.html must not use @import. Inline all styles in files.css.");
  }
  assertNoExternalUrl(html, "html");
}

function assertCssSafe(css: string): void {
  if (CSS_IMPORT_RE.test(css)) {
    fail("files.css must not use @import; inline all styles and use data:/blob: URLs only.");
  }
  if (JAVASCRIPT_SCHEME_RE.test(css)) {
    fail("files.css must not contain javascript: URLs.");
  }
  assertNoExternalUrl(css, "css");
}

function assertJsSafe(js: string): void {
  if (JS_IMPORT_RE.test(js) || JS_DYNAMIC_IMPORT_RE.test(js) || JS_IMPORT_META_RE.test(js)) {
    fail(
      `files.js uses ES module import syntax, which is not supported. Use a classic inline script and the allowlisted packages (${BROWSER_STUDIO_PACKAGES.join(", ")}).`,
    );
  }
  if (JS_EXPORT_RE.test(js)) {
    fail(
      "files.js uses ES module export syntax, which is not supported. Use a classic inline script and register behavior with window.STUDIO.",
    );
  }
  assertNoExternalUrl(js, "js");
}

// ─── Spec normalization ─────────────────────────────────────────────────────

interface NormalizedSpec {
  title: string;
  subtitle: string;
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  packages: StudioPackage[];
  preview: boolean;
  data: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoForbiddenDataKeys(value: unknown, depth: number, seen: WeakSet<object>): void {
  if (depth > 64) fail("spec.data is nested too deeply (limit 64 levels).");
  if (typeof value !== "object" || value === null) return;
  if (seen.has(value)) fail("spec.data must be JSON-serializable (cyclic reference found).");
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) assertNoForbiddenDataKeys(item, depth + 1, seen);
  } else {
    for (const key of Object.keys(value)) {
      if (key === "__proto__") fail('spec.data contains a forbidden key "__proto__".');
      assertNoForbiddenDataKeys((value as Record<string, unknown>)[key], depth + 1, seen);
    }
  }
  seen.delete(value);
}

function normalizePackages(value: unknown): StudioPackage[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail("spec.packages must be an array of package names.");
  const requested = new Set<string>();
  for (const item of value) {
    if (
      typeof item !== "string" ||
      !(BROWSER_STUDIO_PACKAGES as readonly string[]).includes(item)
    ) {
      fail(
        `unsupported package ${JSON.stringify(item)}. Allowed packages: ${BROWSER_STUDIO_PACKAGES.join(", ")}.`,
      );
    }
    requested.add(item);
  }
  // Canonical injection order: GSAP, Three, React.
  return BROWSER_STUDIO_PACKAGES.filter((pkg) => requested.has(pkg));
}

function normalizeSpec(raw: unknown): NormalizedSpec {
  if (!isPlainObject(raw)) fail("spec must be an object.");
  const spec = raw as Partial<Record<keyof BrowserStudioSpec, unknown>>;

  const titleRaw = spec.title === undefined || spec.title === null ? "" : spec.title;
  if (typeof titleRaw !== "string") fail("spec.title must be a string.");
  const subtitleRaw = spec.subtitle === undefined || spec.subtitle === null ? "" : spec.subtitle;
  if (typeof subtitleRaw !== "string") fail("spec.subtitle must be a string when provided.");

  const durationRaw = Number(spec.durationSeconds);
  if (
    typeof spec.durationSeconds !== "number" ||
    !Number.isFinite(durationRaw) ||
    durationRaw <= 0
  ) {
    fail("spec.durationSeconds must be a positive finite number.");
  }
  if (!Number.isFinite(Number(spec.width)) || !Number.isFinite(Number(spec.height))) {
    fail("spec.width and spec.height must be finite numbers.");
  }
  const width = Math.round(Number(spec.width));
  const height = Math.round(Number(spec.height));
  if (width < BROWSER_STUDIO_LIMITS.minWidth || width > BROWSER_STUDIO_LIMITS.maxWidth) {
    fail(
      `spec.width must be an integer between ${BROWSER_STUDIO_LIMITS.minWidth} and ${BROWSER_STUDIO_LIMITS.maxWidth} (got ${String(spec.width)}).`,
    );
  }
  if (height < BROWSER_STUDIO_LIMITS.minHeight || height > BROWSER_STUDIO_LIMITS.maxHeight) {
    fail(
      `spec.height must be an integer between ${BROWSER_STUDIO_LIMITS.minHeight} and ${BROWSER_STUDIO_LIMITS.maxHeight} (got ${String(spec.height)}).`,
    );
  }
  if (typeof spec.fps !== "number" || !Number.isFinite(spec.fps)) {
    fail("spec.fps must be a finite number.");
  }
  const fps = Math.round(spec.fps);
  if (fps < BROWSER_STUDIO_LIMITS.minFps || fps > BROWSER_STUDIO_LIMITS.maxFps) {
    fail(
      `spec.fps must be between ${BROWSER_STUDIO_LIMITS.minFps} and ${BROWSER_STUDIO_LIMITS.maxFps} (got ${String(spec.fps)}).`,
    );
  }
  if (spec.preview !== undefined && spec.preview !== null && typeof spec.preview !== "boolean") {
    fail("spec.preview must be a boolean when provided.");
  }

  let data: Record<string, unknown> = {};
  if (spec.data !== undefined && spec.data !== null) {
    if (!isPlainObject(spec.data)) fail("spec.data must be a plain JSON object.");
    let serialized: string;
    try {
      serialized = JSON.stringify(spec.data);
    } catch {
      fail("spec.data must be JSON-serializable (cyclic references or unsupported values found).");
    }
    if (typeof serialized !== "string") fail("spec.data must be JSON-serializable.");
    let clean: unknown;
    try {
      clean = JSON.parse(serialized);
    } catch {
      fail("spec.data could not be normalized as JSON.");
    }
    assertNoForbiddenDataKeys(clean, 0, new WeakSet<object>());
    if (!isPlainObject(clean)) fail("spec.data must be a plain JSON object.");
    data = clean;
  }

  const packages = normalizePackages(spec.packages);
  const durationSeconds = Math.min(durationRaw, BROWSER_STUDIO_LIMITS.maxDurationSeconds);

  return {
    title: titleRaw.trim().slice(0, BROWSER_STUDIO_LIMITS.maxTitleChars),
    subtitle: subtitleRaw.trim().slice(0, BROWSER_STUDIO_LIMITS.maxSubtitleChars),
    durationSeconds,
    width,
    height,
    fps,
    packages,
    preview: spec.preview === true,
    data,
  };
}

// ─── Files validation ───────────────────────────────────────────────────────

function normalizeFiles(raw: unknown): { html: string; css: string; js: string; bytes: number } {
  if (!isPlainObject(raw)) fail("files must be an object with html, css and js strings.");
  const files = raw as Partial<Record<FileKey, unknown>>;
  const keys: FileKey[] = ["html", "css", "js"];
  const out: Record<FileKey, string> = { html: "", css: "", js: "" };
  for (const key of keys) {
    if (typeof files[key] !== "string") {
      fail(
        `files.${key} must be a string (got ${files[key] === null ? "null" : typeof files[key]}).`,
      );
    }
    out[key] = files[key] as string;
  }
  // Bound authoring before any expensive validation runs.
  let bytes = 0;
  for (const key of keys) bytes += byteLength(out[key]);
  if (bytes > BROWSER_STUDIO_LIMITS.maxFilesBytes) {
    fail(
      `files are too large: ${bytes} bytes combined (limit ${BROWSER_STUDIO_LIMITS.maxFilesBytes} bytes = 6 MB).`,
    );
  }
  assertHtmlSafe(out.html);
  assertCssSafe(out.css);
  assertJsSafe(out.js);
  return { ...out, bytes };
}

const PACKAGE_SCRIPTS: Record<StudioPackage, string> = {
  gsap: GSAP_JS,
  three: THREE_RUNTIME_JS,
  react: REACT_RUNTIME_JS,
  pixi: PIXI_RUNTIME_JS,
  anime: ANIME_RUNTIME_JS,
};

/**
 * Validates and assembles the self-contained Browser Studio HTML document.
 * Throws a clear Error for unsafe/invalid input.
 */
export function buildBrowserStudioHtml(input: {
  files: BrowserStudioFiles;
  spec: BrowserStudioSpec;
}): BrowserStudioBuildResult {
  if (!isPlainObject(input)) fail("buildBrowserStudioHtml requires an object with files and spec.");
  const { files, spec } = input as { files: unknown; spec: unknown };
  // Validate both halves before doing expensive string assembly.
  const normalizedSpec = normalizeSpec(spec);
  const normalizedFiles = normalizeFiles(files);

  const embeddedSpec: BrowserStudioSpec = {
    title: normalizedSpec.title,
    subtitle: normalizedSpec.subtitle,
    durationSeconds: normalizedSpec.durationSeconds,
    width: normalizedSpec.width,
    height: normalizedSpec.height,
    fps: normalizedSpec.fps,
    packages: normalizedSpec.packages,
    preview: normalizedSpec.preview,
    data: normalizedSpec.data,
  };

  const parts: string[] = [];
  parts.push("<!doctype html>");
  parts.push('<html lang="en">');
  parts.push("<head>");
  parts.push('<meta charset="utf-8">');
  parts.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  parts.push(`<meta http-equiv="Content-Security-Policy" content="${STUDIO_CSP}">`);
  parts.push(`<title>${escapeHtml(normalizedSpec.title)}</title>`);
  parts.push(`<style data-studio="base">${BASE_CSS}</style>`);
  parts.push("</head>");
  parts.push("<body>");
  parts.push(
    `<script data-studio="spec">window.__IMAGINEER_READY__ = false; window.__STUDIO_SPEC__ = ${inlineJson(embeddedSpec)};</script>`,
  );
  parts.push(`<script data-studio="runtime">${embedScript(STUDIO_RUNTIME_JS)}</script>`);
  for (const pkg of normalizedSpec.packages) {
    parts.push(
      `<script data-studio="package-${pkg}">${embedScript(PACKAGE_SCRIPTS[pkg])}</script>`,
    );
  }
  if (normalizedFiles.css) {
    parts.push(`<style data-studio="user">${embedStyle(normalizedFiles.css)}</style>`);
  }
  if (normalizedFiles.html) {
    parts.push(normalizedFiles.html);
  }
  if (normalizedFiles.js) {
    parts.push(`<script data-studio="user">${embedScript(normalizedFiles.js)}</script>`);
  }
  parts.push(
    '<script data-studio="boot">window.__STUDIO_START__(); window.__IMAGINEER_READY__ = true;</script>',
  );
  parts.push("</body>");
  parts.push("</html>");
  const html = parts.join("\n");

  const htmlBytes = byteLength(html);
  if (htmlBytes > BROWSER_STUDIO_LIMITS.maxHtmlBytes) {
    fail(
      `built document is too large: ${htmlBytes} bytes (limit ${BROWSER_STUDIO_LIMITS.maxHtmlBytes} bytes; the browser renderer caps scenes at 10 MB).`,
    );
  }
  return { html, htmlBytes, packages: normalizedSpec.packages };
}
