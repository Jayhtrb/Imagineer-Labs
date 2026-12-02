/**
 * Turns editor text into diagnostics with exact source ranges: JSON syntax
 * errors, untrusted-input guard failures, schema errors (from the Video
 * Engine's own `parseComposition`) and semantic warnings. The editor shows
 * them as markers; the live preview only ever receives a validated composition.
 */
import { getCompositionDuration, parseComposition, type Composition } from "@imagineer/video-core";
import { parseTree, printParseErrorCode, type Node, type ParseError } from "jsonc-parser";
import { inspectUntrusted, parseUntrustedJson } from "./guard";
import { applyScope, scopePath, type Scope } from "./scope";

export type Severity = "error" | "warning";

export interface Diagnostic {
  severity: Severity;
  message: string;
  /** Path inside the edited value ("" = root). */
  path: string;
  /** Character offsets in the edited text. */
  start: number;
  end: number;
  source: "syntax" | "guard" | "schema" | "lint";
}

export type DraftAnalysis =
  | { ok: true; composition: Composition; value: unknown; diagnostics: Diagnostic[] }
  | { ok: false; composition: null; value: unknown; diagnostics: Diagnostic[] };

/** Finds the node for a path in a jsonc tree, falling back to the nearest ancestor. */
function locate(root: Node | undefined, path: (string | number)[]): Node | undefined {
  let node = root;
  for (const segment of path) {
    if (!node) return undefined;
    let next: Node | undefined;
    if (node.type === "array") {
      next = node.children?.[typeof segment === "number" ? segment : Number(segment)];
    } else if (node.type === "object") {
      const prop = node.children?.find((p) => p.children?.[0]?.value === String(segment));
      // Point at the value, or at the key when there is no value.
      next = prop?.children?.[1] ?? prop;
    }
    if (!next) return node;
    node = next;
  }
  return node;
}

function range(root: Node | undefined, path: (string | number)[], textLength: number) {
  const node = locate(root, path);
  if (!node) return { start: 0, end: Math.min(1, textLength) };
  // Highlight the key for object/array values so markers stay small.
  const keyNode =
    (node.type === "object" || node.type === "array") && node.parent?.type === "property"
      ? node.parent.children?.[0]
      : undefined;
  const target = keyNode ?? node;
  return { start: target.offset, end: target.offset + Math.max(1, target.length) };
}

const segmentsOf = (path: string): (string | number)[] =>
  path === "" ? [] : path.split(".").map((s) => (/^\d+$/.test(s) ? Number(s) : s));

/** Semantic warnings: valid but probably not what was meant. */
export function lintComposition(c: Composition): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  c.scenes.forEach((scene, i) => {
    scene.layers.forEach((layer, j) => {
      const base = `scenes.${i}.layers.${j}`;
      if (layer.from >= scene.durationInFrames) {
        out.push({
          path: `${base}.from`,
          message: `Starts at frame ${layer.from}, after the scene ends (${scene.durationInFrames}) — it will never be visible.`,
        });
        return;
      }
      const length = layer.durationInFrames ?? scene.durationInFrames - layer.from;
      layer.animations.forEach((animation, k) => {
        const lastFrame = Math.max(...animation.keyframes.map((kf) => kf.frame));
        if (lastFrame > length) {
          out.push({
            path: `${base}.animations.${k}.keyframes`,
            message: `Keyframes run to frame ${lastFrame} but the layer is only ${length} frames long.`,
          });
        }
      });
      const inOut = (layer.enter?.durationInFrames ?? 0) + (layer.exit?.durationInFrames ?? 0);
      if (inOut > length) {
        out.push({
          path: `${base}.${layer.exit ? "exit" : "enter"}`,
          message: `Enter + exit animations (${inOut} frames) are longer than the layer (${length}).`,
        });
      }
      if (
        layer.type !== "image" &&
        (layer.x < -c.width ||
          layer.x > c.width * 2 ||
          layer.y < -c.height ||
          layer.y > c.height * 2)
      ) {
        out.push({ path: `${base}.x`, message: "This layer is far outside the canvas." });
      }
    });
  });
  if (
    getCompositionDuration(c) > 0 &&
    c.subtitles.some((s) => s.startFrame >= getCompositionDuration(c))
  ) {
    out.push({ path: "subtitles", message: "Some subtitles start after the video ends." });
  }
  return out;
}

/**
 * Analyses editor text for a scope. `base` is the last valid composition the
 * scope is merged into (required for scene scopes).
 */
export function analyzeDraft(text: string, scope: Scope, base: Composition | null): DraftAnalysis {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: false, disallowComments: true });
  const fail = (diagnostics: Diagnostic[], value: unknown = undefined): DraftAnalysis => ({
    ok: false,
    composition: null,
    value,
    diagnostics,
  });

  if (errors.length) {
    return fail(
      errors.slice(0, 20).map((e) => ({
        severity: "error",
        source: "syntax",
        path: "",
        message: `JSON syntax: ${printParseErrorCode(e.error)
          .replace(/([a-z])([A-Z])/g, "$1 $2")
          .toLowerCase()}`,
        start: e.offset,
        end: e.offset + Math.max(1, e.length),
      })),
    );
  }

  const parsed = parseUntrustedJson(text);
  if (!parsed.ok) {
    const where = parsed.error.path
      ? range(root, parsed.error.path, text.length)
      : { start: parsed.error.offset ?? 0, end: (parsed.error.offset ?? 0) + 1 };
    return fail([
      {
        severity: "error",
        source: "guard",
        path: parsed.error.path?.join(".") ?? "",
        message: parsed.error.message,
        ...where,
      },
    ]);
  }

  let candidate: unknown;
  let prefix: (string | number)[] = [];
  if (scope.kind === "scene") {
    if (!base) {
      return fail(
        [
          {
            severity: "error",
            source: "schema",
            path: "",
            message: "Fix the whole composition first.",
            start: 0,
            end: 1,
          },
        ],
        parsed.value,
      );
    }
    const p = scopePath(scope, base);
    if (!p) {
      return fail(
        [
          {
            severity: "error",
            source: "schema",
            path: "",
            message: `Scene "${scope.sceneId}" no longer exists.`,
            start: 0,
            end: 1,
          },
        ],
        parsed.value,
      );
    }
    prefix = p;
    candidate = applyScope(base, scope, parsed.value);
  } else {
    candidate = parsed.value;
  }

  const toLocal = (path: string) => {
    const segments = segmentsOf(path);
    const inside = prefix.every((s, i) => segments[i] === s);
    return inside ? { local: segments.slice(prefix.length), inside } : { local: [], inside };
  };

  const result = parseComposition(candidate);
  if (!result.success) {
    return fail(
      result.errors.map((e) => {
        const { local, inside } = toLocal(e.path);
        return {
          severity: "error" as const,
          source: "schema" as const,
          path: local.join("."),
          message: inside ? e.message : `${e.path || "(composition)"}: ${e.message}`,
          ...range(root, local, text.length),
        };
      }),
      parsed.value,
    );
  }

  const warnings = lintComposition(result.composition).flatMap((w) => {
    const { local, inside } = toLocal(w.path);
    if (!inside) return [];
    return [
      {
        severity: "warning" as const,
        source: "lint" as const,
        path: local.join("."),
        message: w.message,
        ...range(root, local, text.length),
      },
    ];
  });
  return { ok: true, composition: result.composition, value: parsed.value, diagnostics: warnings };
}

/** Validates an already-parsed untrusted value (sandbox or model output) as a full composition. */
export function validateUntrustedComposition(
  value: unknown,
): { ok: true; composition: Composition } | { ok: false; errors: string[] } {
  const problem = inspectUntrusted(value);
  if (problem) return { ok: false, errors: [problem.message] };
  const result = parseComposition(value);
  return result.success
    ? { ok: true, composition: result.composition }
    : { ok: false, errors: result.errors.map((e) => `${e.path || "(root)"}: ${e.message}`) };
}

/** 1-based line/column for an offset (for Monaco markers and messages). */
export function offsetToPosition(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lastBreak = -1;
  for (let i = 0; i < Math.min(offset, text.length); i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastBreak = i;
    }
  }
  return { line, column: offset - lastBreak };
}
