/**
 * A small, defensive subset of JSON Patch (RFC 6902): add, remove, replace.
 * Used for AI-proposed edits. Operates on a clone; never mutates its input;
 * refuses prototype-polluting keys.
 */
import { z } from "zod";
import { cloneJson, FORBIDDEN_KEYS } from "./guard";

export const patchOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), path: z.string().max(300), value: z.unknown() }),
  z.object({ op: z.literal("replace"), path: z.string().max(300), value: z.unknown() }),
  z.object({ op: z.literal("remove"), path: z.string().max(300) }),
]);
export type PatchOperation = z.infer<typeof patchOperationSchema>;

export class PatchError extends Error {
  constructor(
    message: string,
    readonly index: number,
  ) {
    super(message);
    this.name = "PatchError";
  }
}

export function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) throw new Error(`"${pointer}" must start with "/".`);
  return pointer
    .slice(1)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
}

export function toPointer(path: (string | number)[]): string {
  return path.map((s) => `/${String(s).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

function child(container: unknown, key: string, pointer: string): unknown {
  if (Array.isArray(container)) {
    const i = Number(key);
    if (!/^\d+$/.test(key) || i >= container.length) throw new Error(`${pointer} doesn't exist.`);
    return container[i];
  }
  if (container && typeof container === "object") {
    if (!Object.prototype.hasOwnProperty.call(container, key))
      throw new Error(`${pointer} doesn't exist.`);
    return (container as Record<string, unknown>)[key];
  }
  throw new Error(`${pointer} doesn't exist.`);
}

/** Applies operations in order; throws `PatchError` naming the failing operation. */
export function applyPatch<T>(document: T, operations: readonly PatchOperation[]): T {
  let doc: unknown = cloneJson(document);
  operations.forEach((operation, index) => {
    try {
      const segments = parsePointer(operation.path);
      if (segments.some((s) => FORBIDDEN_KEYS.has(s)))
        throw new Error(`${operation.path} uses a forbidden key.`);
      const value = "value" in operation ? cloneJson(operation.value ?? null) : undefined;
      if (segments.length === 0) {
        if (operation.op === "remove") throw new Error("Can't remove the whole document.");
        doc = value;
        return;
      }
      const last = segments[segments.length - 1]!;
      let parent: unknown = doc;
      for (const s of segments.slice(0, -1)) parent = child(parent, s, operation.path);

      if (Array.isArray(parent)) {
        const i = last === "-" ? parent.length : Number(last);
        if (!/^(\d+|-)$/.test(last) || Number.isNaN(i))
          throw new Error(`Bad array index in ${operation.path}.`);
        if (operation.op === "add") {
          if (i > parent.length) throw new Error(`${operation.path} is past the end of the list.`);
          parent.splice(i, 0, value);
        } else {
          if (i >= parent.length) throw new Error(`${operation.path} doesn't exist.`);
          if (operation.op === "remove") parent.splice(i, 1);
          else parent[i] = value;
        }
        return;
      }
      if (!parent || typeof parent !== "object")
        throw new Error(`${operation.path} doesn't exist.`);
      const obj = parent as Record<string, unknown>;
      const exists = Object.prototype.hasOwnProperty.call(obj, last);
      if (operation.op === "remove") {
        if (!exists) throw new Error(`${operation.path} doesn't exist.`);
        delete obj[last];
      } else if (operation.op === "replace" && !exists) {
        // Lenient: models often "replace" an optional field that isn't set yet.
        obj[last] = value;
      } else {
        obj[last] = value;
      }
    } catch (error) {
      throw new PatchError(`Change ${index + 1}: ${(error as Error).message}`, index);
    }
  });
  return doc as T;
}
