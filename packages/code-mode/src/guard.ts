/**
 * Untrusted input guard. Everything that reaches Code Mode from outside the
 * schema — typed or pasted code, imported files, AI proposals, sandbox output —
 * goes through here before it is validated against the composition schema.
 *
 * The schema decides what is *valid*; this decides what is *safe to even look
 * at*: bounded size, bounded nesting and node count, and no keys that can
 * pollute prototypes when objects are later spread or merged.
 */

export const GUARD_LIMITS = {
  /** Same bound as the database check on `video_compositions.spec`. */
  maxBytes: 2_000_000,
  maxDepth: 32,
  maxNodes: 200_000,
  maxKeyLength: 200,
} as const;

export type GuardLimits = Partial<Record<keyof typeof GUARD_LIMITS, number>>;

/** Keys rejected anywhere in untrusted JSON. */
export const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface GuardError {
  message: string;
  /** Character offset in the source text, when known. */
  offset?: number;
  /** JSON path of the offending value, when known. */
  path?: (string | number)[];
}

export type GuardResult<T = unknown> = { ok: true; value: T } | { ok: false; error: GuardError };

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Checks an already-parsed value (e.g. sandbox output, model output). */
export function inspectUntrusted(
  value: unknown,
  limits: GuardLimits = {},
): GuardError | null {
  const maxDepth = limits.maxDepth ?? GUARD_LIMITS.maxDepth;
  const maxNodes = limits.maxNodes ?? GUARD_LIMITS.maxNodes;
  let nodes = 0;
  const stack: { value: unknown; depth: number; path: (string | number)[] }[] = [
    { value, depth: 0, path: [] },
  ];
  while (stack.length) {
    const { value: v, depth, path } = stack.pop()!;
    if (++nodes > maxNodes) return { message: `Too many values (more than ${maxNodes}).`, path };
    if (depth > maxDepth) return { message: `Nested too deeply (more than ${maxDepth}).`, path };
    if (typeof v === "number" && !Number.isFinite(v))
      return { message: "Numbers must be finite.", path };
    if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint")
      return { message: `A ${typeof v} is not allowed in a composition.`, path };
    if (v === undefined) return { message: "undefined is not allowed in a composition.", path };
    if (v && typeof v === "object") {
      if (Array.isArray(v)) {
        v.forEach((item, i) => stack.push({ value: item, depth: depth + 1, path: [...path, i] }));
        continue;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null)
        return { message: "Only plain JSON objects are allowed.", path };
      for (const key of Object.keys(v)) {
        if (FORBIDDEN_KEYS.has(key)) return { message: `The key "${key}" is not allowed.`, path };
        if (key.length > GUARD_LIMITS.maxKeyLength)
          return { message: "An object key is too long.", path };
        stack.push({
          value: (v as Record<string, unknown>)[key],
          depth: depth + 1,
          path: [...path, key],
        });
      }
    }
  }
  return null;
}

/** Parses untrusted JSON text with size, depth, node and key checks. */
export function parseUntrustedJson(
  text: string,
  limits: GuardLimits = {},
): GuardResult {
  const maxBytes = limits.maxBytes ?? GUARD_LIMITS.maxBytes;
  if (text.length > maxBytes || byteLength(text) > maxBytes) {
    return { ok: false, error: { message: `This is larger than ${maxBytes / 1_000_000} MB.` } };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    const message = (e as Error).message;
    const position = /position (\d+)/.exec(message);
    return {
      ok: false,
      error: {
        message: `Invalid JSON: ${message.replace(/^JSON\.parse: /, "")}`,
        offset: position ? Number(position[1]) : undefined,
      },
    };
  }
  const problem = inspectUntrusted(value, limits);
  return problem ? { ok: false, error: problem } : { ok: true, value };
}

/** Deep, prototype-free clone of JSON data (drops anything non-JSON). */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
