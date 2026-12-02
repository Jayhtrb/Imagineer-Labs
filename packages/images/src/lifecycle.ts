/**
 * Visual asset lifecycle. Mirrors `private.visual_asset_transitions` in
 * `supabase/migrations/20261207000000_visual_assets.sql`; a test keeps the two
 * identical. The database is the enforcement point; this copy lets the app
 * explain and pre-check actions.
 *
 *   proposed ─▶ generating ─▶ generated ─▶ approved ─▶ attached
 *       │           │             │           │
 *       │           ▼             ▼           ▼
 *       │        failed ──┐    rejected ◀─────┘
 *       │           ▲     │       │  ▲
 *       │           └─────┘ retry │  └ reconsider (rejected → approved)
 *       ▼                         ▼
 *   archived ◀───────────── (any non-terminal state except generating/attached)
 */

export const VISUAL_ASSET_STATES = [
  "proposed",
  "generating",
  "generated",
  "approved",
  "attached",
  "failed",
  "rejected",
  "archived",
] as const;
export type VisualAssetState = (typeof VISUAL_ASSET_STATES)[number];

export const VISUAL_ASSET_TRANSITIONS: Record<VisualAssetState, readonly VisualAssetState[]> = {
  proposed: ["generating", "archived"],
  generating: ["generated", "failed"],
  generated: ["approved", "rejected", "archived"],
  failed: ["generating", "archived"],
  approved: ["attached", "rejected", "archived"],
  rejected: ["approved", "archived"],
  // Attached assets are in use by a composition; detaching is a later increment.
  attached: [],
  archived: [],
};

export function canTransition(from: VisualAssetState, to: VisualAssetState): boolean {
  return VISUAL_ASSET_TRANSITIONS[from].includes(to);
}

export class LifecycleError extends Error {
  constructor(
    readonly from: VisualAssetState,
    readonly to: VisualAssetState,
  ) {
    super(`A ${from} asset can't become ${to}.`);
    this.name = "LifecycleError";
  }
}

export function assertTransition(from: VisualAssetState, to: VisualAssetState): void {
  if (!canTransition(from, to)) throw new LifecycleError(from, to);
}

export function isTerminal(state: VisualAssetState): boolean {
  return VISUAL_ASSET_TRANSITIONS[state].length === 0;
}

/** Only approved assets may be offered for insertion into a composition. */
export function isInsertable(state: VisualAssetState): boolean {
  return state === "approved" || state === "attached";
}

/** All allowed (from, to) pairs. */
export function transitionPairs(): [VisualAssetState, VisualAssetState][] {
  return VISUAL_ASSET_STATES.flatMap((from) =>
    VISUAL_ASSET_TRANSITIONS[from].map((to) => [from, to] as [VisualAssetState, VisualAssetState]),
  );
}
