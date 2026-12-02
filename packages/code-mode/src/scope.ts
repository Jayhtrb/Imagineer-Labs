import type { Composition } from "@imagineer/video-core";
import { cloneJson } from "./guard";

/**
 * What the code editor is showing. Editing a single scene keeps the document
 * short and focused (and keeps AI prompts small); edits are merged back into
 * the full composition before validation, so the schema always sees the whole.
 */
export type Scope = { kind: "composition" } | { kind: "scene"; sceneId: string };

export const COMPOSITION_SCOPE: Scope = { kind: "composition" };

export function scopeKey(scope: Scope): string {
  return scope.kind === "composition" ? "composition" : `scene:${scope.sceneId}`;
}

export function parseScopeKey(key: string): Scope {
  if (key.startsWith("scene:") && /^[A-Za-z0-9_-]{1,64}$/.test(key.slice(6)))
    return { kind: "scene", sceneId: key.slice(6) };
  return COMPOSITION_SCOPE;
}

export function scopeLabel(scope: Scope, composition?: Composition | null): string {
  if (scope.kind === "composition") return "Whole composition";
  const scene = composition?.scenes.find((s) => s.id === scope.sceneId);
  return `Scene: ${scene?.name ?? scope.sceneId}`;
}

/** Path of the scoped value inside the composition (for error mapping). */
export function scopePath(scope: Scope, composition: Composition): (string | number)[] | null {
  if (scope.kind === "composition") return [];
  const index = composition.scenes.findIndex((s) => s.id === scope.sceneId);
  return index < 0 ? null : ["scenes", index];
}

/** The value shown in the editor for a scope. */
export function extractScope(composition: Composition, scope: Scope): unknown {
  if (scope.kind === "composition") return cloneJson(composition);
  const scene = composition.scenes.find((s) => s.id === scope.sceneId);
  return scene ? cloneJson(scene) : null;
}

/** Pretty JSON for the editor. */
export function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/**
 * Puts an edited scope value back into a composition. Returns the *unvalidated*
 * candidate; callers validate the whole composition afterwards.
 */
export function applyScope(base: Composition, scope: Scope, value: unknown): unknown {
  if (scope.kind === "composition") return value;
  const index = base.scenes.findIndex((s) => s.id === scope.sceneId);
  if (index < 0) throw new Error(`Scene "${scope.sceneId}" no longer exists.`);
  const next = cloneJson(base) as unknown as { scenes: unknown[] };
  next.scenes[index] = value;
  return next;
}

/** After an edit, the scope to keep showing (follows a renamed scene). */
export function followScope(scope: Scope, before: Composition, after: Composition): Scope {
  if (scope.kind === "composition") return scope;
  if (after.scenes.some((s) => s.id === scope.sceneId)) return scope;
  const index = before.scenes.findIndex((s) => s.id === scope.sceneId);
  const renamed = index >= 0 ? after.scenes[index] : undefined;
  return renamed ? { kind: "scene", sceneId: renamed.id } : COMPOSITION_SCOPE;
}
