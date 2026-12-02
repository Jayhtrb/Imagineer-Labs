/**
 * Browser sandbox for user-written transform scripts.
 *
 * Scripts are untrusted JavaScript. They never run on the application server
 * or the render workers. They run only in the user's browser, three layers deep:
 *
 *   app page ──postMessage──▶ sandboxed <iframe> (opaque origin, strict CSP)
 *                               └──▶ dedicated Worker (fresh per run, globals locked down)
 *
 * - The iframe has `sandbox="allow-scripts"` (no same-origin): no cookies,
 *   storage, parent DOM or app credentials. Its CSP blocks all network
 *   (`connect-src 'none'`, `default-src 'none'`) and only allows the runner's
 *   own hashed script, `blob:` workers and `eval` for the user's code.
 * - The worker deletes network/storage/messaging globals before the user's
 *   code exists, runs it synchronously, and is terminated after every run or
 *   when the time limit passes (infinite loops included).
 * - The only thing that comes back is a JSON string. The host parses it as
 *   untrusted input and validates it as a composition before showing a diff;
 *   nothing is applied without the user accepting it.
 */
import { z } from "zod";

export const SANDBOX_LIMITS = {
  maxCodeBytes: 20_000,
  maxInputBytes: 2_000_000,
  maxOutputBytes: 2_000_000,
  timeoutMs: 2_000,
  /** Extra grace before the host tears the whole iframe down. */
  hostGraceMs: 1_000,
  maxLogs: 50,
  maxLogLength: 500,
} as const;

export const SANDBOX_MESSAGE = {
  ready: "imagineer:sandbox-ready",
  run: "imagineer:sandbox-run",
  result: "imagineer:sandbox-result",
} as const;

export const sandboxRunSchema = z.object({
  type: z.literal(SANDBOX_MESSAGE.run),
  runId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  code: z.string().max(SANDBOX_LIMITS.maxCodeBytes),
  input: z.string().max(SANDBOX_LIMITS.maxInputBytes),
  timeoutMs: z.number().int().min(50).max(10_000),
});
export type SandboxRun = z.infer<typeof sandboxRunSchema>;

const logs = z
  .array(z.string().max(SANDBOX_LIMITS.maxLogLength))
  .max(SANDBOX_LIMITS.maxLogs)
  .default([]);

export const sandboxResultSchema = z.discriminatedUnion("ok", [
  z.object({
    type: z.literal(SANDBOX_MESSAGE.result),
    runId: z.string().max(64),
    ok: z.literal(true),
    output: z.string().max(SANDBOX_LIMITS.maxOutputBytes),
    logs,
    durationMs: z.number().min(0).max(60_000),
  }),
  z.object({
    type: z.literal(SANDBOX_MESSAGE.result),
    runId: z.string().max(64),
    ok: z.literal(false),
    error: z.string().max(1000),
    timedOut: z.boolean().default(false),
    logs,
    durationMs: z.number().min(0).max(60_000),
  }),
]);
export type SandboxResult = z.infer<typeof sandboxResultSchema>;

/** Validates a message from the iframe. Anything unexpected is dropped. */
export function parseSandboxResult(data: unknown, runId: string): SandboxResult | null {
  const parsed = sandboxResultSchema.safeParse(data);
  if (!parsed.success || parsed.data.runId !== runId) return null;
  return parsed.data;
}

export function newRunId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Worker body. Runs in a fresh dedicated worker per script run. It locks down
 * capabilities *before* receiving the user's code, then executes it once.
 */
export const WORKER_SOURCE = String.raw`"use strict";
(() => {
  const send = self.postMessage.bind(self);
  const MAX_OUTPUT = ${SANDBOX_LIMITS.maxOutputBytes};
  const MAX_LOGS = ${SANDBOX_LIMITS.maxLogs};
  const MAX_LOG = ${SANDBOX_LIMITS.maxLogLength};
  const blocked = [
    "fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "WebTransport",
    "importScripts", "indexedDB", "caches", "BroadcastChannel", "Worker", "SharedWorker",
    "Request", "Response", "Headers", "FileReader", "FileReaderSync", "Notification",
    "setTimeout", "setInterval", "queueMicrotask", "requestAnimationFrame", "postMessage",
    "close", "navigator", "location", "crypto", "performance", "Atomics", "SharedArrayBuffer",
    "WebAssembly", "ServiceWorker", "Cache", "CacheStorage", "IDBFactory", "StorageManager"
  ];
  // Remove capabilities from the global object and every prototype it inherits
  // from (so e.g. WorkerGlobalScope.prototype.fetch.call(self) is gone too).
  // The CSP (connect-src 'none') is the primary network boundary; this is depth.
  for (let p = self; p; p = Object.getPrototypeOf(p)) {
    for (const name of blocked) {
      try { delete p[name]; } catch (e) {}
    }
  }
  for (const name of blocked) {
    try { Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }); } catch (e) {}
  }
  const out = [];
  const fmt = (v) => { try { return typeof v === "string" ? v : JSON.stringify(v); } catch (e) { return String(v); } };
  const log = (...args) => { if (out.length < MAX_LOGS) out.push(args.map(fmt).join(" ").slice(0, MAX_LOG)); };
  const consoleShim = Object.freeze({ log, info: log, warn: log, error: log, debug: log });
  try { Object.defineProperty(self, "console", { value: consoleShim, writable: false, configurable: false }); } catch (e) {}

  let used = false;
  self.onmessage = (event) => {
    if (used) return;
    used = true;
    self.onmessage = null;
    const started = Date.now();
    const finish = (payload) => send(Object.assign({ logs: out, durationMs: Date.now() - started }, payload));
    try {
      const data = event.data || {};
      const composition = JSON.parse(String(data.input));
      const fps = Number(composition && composition.fps) || 30;
      const helpers = Object.freeze({
        frames: (seconds) => Math.max(0, Math.round(Number(seconds) * fps)),
        seconds: (frames) => Number(frames) / fps,
        clone: (value) => JSON.parse(JSON.stringify(value)),
        range: (n) => Array.from({ length: Math.max(0, Math.min(10000, Math.floor(n))) }, (_, i) => i),
        clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
        lerp: (a, b, t) => a + (b - a) * t,
      });
      const fn = new Function("composition", "helpers", "console", '"use strict";\n' + String(data.code));
      const returned = fn(composition, helpers, consoleShim);
      if (returned && typeof returned.then === "function") throw new Error("Scripts must be synchronous (no async/await or promises).");
      const result = returned === undefined ? composition : returned;
      const output = JSON.stringify(result);
      if (typeof output !== "string") throw new Error("The script must return a composition object.");
      if (output.length > MAX_OUTPUT) throw new Error("The script's result is larger than " + MAX_OUTPUT / 1e6 + " MB.");
      finish({ ok: true, output });
    } catch (error) {
      const message = error && error.message ? String(error.message) : String(error);
      finish({ ok: false, error: message.slice(0, 900) });
    }
  };
})();
`;

/**
 * Runner script inside the sandboxed iframe. It only talks to its parent,
 * starts one worker per run and enforces the time limit by terminating it.
 */
export const RUNNER_SCRIPT = String.raw`"use strict";
(() => {
  const WORKER_SOURCE = ${JSON.stringify(WORKER_SOURCE)};
  const MAX_CODE = ${SANDBOX_LIMITS.maxCodeBytes};
  const MAX_INPUT = ${SANDBOX_LIMITS.maxInputBytes};
  const workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
  let busy = false;
  const reply = (payload) => window.parent.postMessage(Object.assign({ type: "${SANDBOX_MESSAGE.result}" }, payload), "*");

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const m = event.data;
    if (!m || m.type !== "${SANDBOX_MESSAGE.run}" || typeof m.runId !== "string") return;
    if (busy) return reply({ runId: m.runId, ok: false, error: "Another script is still running.", logs: [], durationMs: 0 });
    if (typeof m.code !== "string" || m.code.length > MAX_CODE) return reply({ runId: m.runId, ok: false, error: "The script is too long.", logs: [], durationMs: 0 });
    if (typeof m.input !== "string" || m.input.length > MAX_INPUT) return reply({ runId: m.runId, ok: false, error: "The composition is too large.", logs: [], durationMs: 0 });
    const timeoutMs = Math.min(10000, Math.max(50, Number(m.timeoutMs) || 2000));
    busy = true;
    const started = Date.now();
    let worker;
    const done = (payload) => {
      if (!busy) return;
      busy = false;
      clearTimeout(timer);
      try { worker && worker.terminate(); } catch (e) {}
      reply(Object.assign({ runId: m.runId }, payload));
    };
    const timer = setTimeout(() => done({
      ok: false, timedOut: true, logs: [], durationMs: Date.now() - started,
      error: "The script took longer than " + timeoutMs + " ms and was stopped.",
    }), timeoutMs);
    try {
      worker = new Worker(workerUrl);
    } catch (e) {
      return done({ ok: false, error: "The sandbox could not start a worker.", logs: [], durationMs: 0 });
    }
    worker.onmessage = (e) => {
      const r = e.data || {};
      if (r.ok === true && typeof r.output === "string") done({ ok: true, output: r.output, logs: r.logs || [], durationMs: r.durationMs || 0 });
      else done({ ok: false, error: String(r.error || "The script failed."), logs: r.logs || [], durationMs: r.durationMs || 0 });
    };
    worker.onerror = (e) => { e.preventDefault(); done({ ok: false, error: String(e.message || "The script failed."), logs: [], durationMs: Date.now() - started }); };
    worker.postMessage({ code: m.code, input: m.input });
  });
  window.parent.postMessage({ type: "${SANDBOX_MESSAGE.ready}" }, "*");
})();
`;

async function sha256Base64(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The runner document and its Content-Security-Policy (hash-pinned script). */
export async function sandboxDocument(): Promise<{ html: string; csp: string }> {
  const hash = await sha256Base64(RUNNER_SCRIPT);
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${hash}' 'unsafe-eval'`,
    "worker-src blob:",
    "connect-src 'none'",
    "img-src 'none'",
    "style-src 'none'",
    "font-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "child-src blob:",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
    "sandbox allow-scripts",
  ].join("; ");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>sandbox</title></head><body><script>${RUNNER_SCRIPT}</script></body></html>`;
  return { html, csp };
}

export const EXAMPLE_SCRIPT = `// Runs in an isolated browser sandbox: no network, no storage, no access to
// this page or your account. \`composition\` is a copy of your current draft.
// Edit it (or return a new object). The result is validated and shown as a
// diff before anything changes.

composition.scenes.forEach((scene) => {
  scene.layers
    .filter((layer) => layer.type === "text")
    .forEach((layer, i) => {
      // Stagger text entrances by 4 frames.
      layer.from = Math.min(scene.durationInFrames - 1, i * 4);
      layer.enter = { type: "slideUp", durationInFrames: helpers.frames(0.4), easing: "easeOut", distance: 60 };
    });
});
return composition;
`;
