/**
 * Structural diff and three-way merge for composition JSON.
 *
 * Arrays whose items all carry a unique string `id` (scenes, layers, audio
 * tracks) are compared by id rather than by position, so reordering or
 * inserting a scene doesn't look like every later scene changed — and two
 * people editing different scenes merge cleanly.
 */
import { cloneJson } from "./guard";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Keyed = { [key: string]: Json | Keyed } & { "#order"?: string[] };

const ORDER = "#order";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isIdArray(v: unknown): v is { id: string }[] {
  if (!Array.isArray(v) || v.length === 0) return false;
  const ids = new Set<string>();
  for (const item of v) {
    if (!isPlainObject(item) || typeof item.id !== "string" || ids.has(item.id)) return false;
    ids.add(item.id);
  }
  return true;
}

/** Converts id-keyed arrays to objects (with an order list) so they diff by id. */
function normalize(v: unknown): unknown {
  if (isIdArray(v)) {
    const out: Record<string, unknown> = { [ORDER]: v.map((item) => item.id) };
    for (const item of v) out[`id:${item.id}`] = normalize(item);
    return out;
  }
  if (Array.isArray(v)) return v.map(normalize);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = normalize(val);
    return out;
  }
  return v;
}

function denormalize(v: unknown): unknown {
  if (isPlainObject(v) && Array.isArray(v[ORDER])) {
    const order = v[ORDER] as string[];
    const keys = Object.keys(v).filter((k) => k.startsWith("id:"));
    const seen = new Set<string>();
    const items: unknown[] = [];
    for (const id of order) {
      const key = `id:${id}`;
      if (key in v && !seen.has(key)) {
        seen.add(key);
        items.push(denormalize(v[key]));
      }
    }
    for (const key of keys) if (!seen.has(key)) items.push(denormalize(v[key]));
    return items;
  }
  if (Array.isArray(v)) return v.map(denormalize);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = denormalize(val);
    return out;
  }
  return v;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ak = Object.keys(a as object);
  const bk = Object.keys(b as object);
  return (
    ak.length === bk.length &&
    ak.every(
      (k) =>
        Object.prototype.hasOwnProperty.call(b, k) &&
        deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  );
}

export interface StructuralChange {
  /** Human-readable path, e.g. `scenes › intro › layers › title › enter.type`. */
  path: string;
  kind: "added" | "removed" | "changed" | "reordered";
  before?: unknown;
  after?: unknown;
}

function label(segments: string[]): string {
  return segments
    .map((s) => (s.startsWith("id:") ? `[${s.slice(3)}]` : s))
    .join(".")
    .replace(/\.\[/g, "[");
}

/** Lists what changed between two JSON values (capped). */
export function describeChanges(before: unknown, after: unknown, limit = 200): StructuralChange[] {
  const changes: StructuralChange[] = [];
  const walk = (a: unknown, b: unknown, path: string[]) => {
    if (changes.length >= limit || deepEqual(a, b)) return;
    if (isPlainObject(a) && isPlainObject(b)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const key of keys) {
        if (key === ORDER) {
          const ao = (a[ORDER] as string[]).filter((id) => `id:${id}` in b);
          const bo = (b[ORDER] as string[]).filter((id) => `id:${id}` in a);
          if (!deepEqual(ao, bo)) changes.push({ path: label(path), kind: "reordered" });
          continue;
        }
        if (!(key in a))
          changes.push({ path: label([...path, key]), kind: "added", after: denormalize(b[key]) });
        else if (!(key in b))
          changes.push({
            path: label([...path, key]),
            kind: "removed",
            before: denormalize(a[key]),
          });
        else walk(a[key], b[key], [...path, key]);
        if (changes.length >= limit) return;
      }
      return;
    }
    changes.push({
      path: label(path) || "(root)",
      kind: "changed",
      before: denormalize(a),
      after: denormalize(b),
    });
  };
  walk(normalize(before), normalize(after), []);
  return changes;
}

export interface MergeResult<T> {
  merged: T;
  /** Paths both sides changed differently; `merged` holds the `prefer` side there. */
  conflicts: { path: string; mine: unknown; theirs: unknown }[];
}

/**
 * Three-way merge: applies the changes from `base → mine` onto `theirs`
 * (the newer saved version). Concurrent changes to the same value are
 * conflicts; by default the newer saved value wins there and the conflict is
 * reported, so nothing is lost silently.
 */
export function mergeThreeWay<T>(
  base: T,
  mine: T,
  theirs: T,
  prefer: "theirs" | "mine" = "theirs",
): MergeResult<T> {
  const conflicts: MergeResult<T>["conflicts"] = [];
  const ABSENT = Symbol("absent");
  type V = unknown | typeof ABSENT;

  const merge = (b: V, m: V, t: V, path: string[]): V => {
    if (deepEqual(m, t)) return m;
    if (deepEqual(b, m)) return t;
    if (deepEqual(b, t)) return m;
    if (isPlainObject(b) && isPlainObject(m) && isPlainObject(t)) {
      const out: Record<string, unknown> = {};
      const keys = new Set([...Object.keys(t), ...Object.keys(m), ...Object.keys(b)]);
      for (const key of keys) {
        if (key === ORDER) continue;
        const value = merge(
          key in b ? b[key] : ABSENT,
          key in m ? m[key] : ABSENT,
          key in t ? t[key] : ABSENT,
          [...path, key],
        );
        if (value !== ABSENT) out[key] = value;
      }
      if (ORDER in t || ORDER in m) {
        const bo = (b[ORDER] as string[] | undefined) ?? [];
        const mo = (m[ORDER] as string[] | undefined) ?? [];
        const to = (t[ORDER] as string[] | undefined) ?? [];
        // Keep their order unless only I reordered; append my new ids.
        const order = deepEqual(bo, to) ? mo : [...to, ...mo.filter((id) => !to.includes(id))];
        out[ORDER] = order;
      }
      return out;
    }
    conflicts.push({
      path: label(path) || "(root)",
      mine: m === ABSENT ? undefined : denormalize(m),
      theirs: t === ABSENT ? undefined : denormalize(t),
    });
    return prefer === "mine" ? m : t;
  };

  const result = merge(normalize(base), normalize(mine), normalize(theirs), []);
  return {
    merged: cloneJson(denormalize(result === ABSENT ? null : result)) as T,
    conflicts,
  };
}

export type { Json, Keyed };
