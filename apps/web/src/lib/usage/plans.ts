/**
 * Plan tiers and the limits enforced by the application service layer.
 * These mirror the `public.plan_tier` enum and the guidance in the Phase 8
 * migration; the database hard backstops (e.g. max active render jobs) still
 * apply independently.
 */

export type PlanTier = "free" | "pro" | "scale";

export interface PlanLimits {
  maxProjects: number;
  maxRendersPerMonth: number;
  maxAiGenerationsPerMonth: number;
}

/** `-1` means unlimited. */
export const PLAN_LIMITS: Record<PlanTier, PlanLimits> = {
  free: { maxProjects: 3, maxRendersPerMonth: 10, maxAiGenerationsPerMonth: 50 },
  pro: { maxProjects: 20, maxRendersPerMonth: 100, maxAiGenerationsPerMonth: 1000 },
  scale: { maxProjects: -1, maxRendersPerMonth: -1, maxAiGenerationsPerMonth: -1 },
};

export const PLAN_LABELS: Record<PlanTier, string> = {
  free: "Free",
  pro: "Pro",
  scale: "Scale",
};

export const LIMIT_KEYS = [
  "maxProjects",
  "maxRendersPerMonth",
  "maxAiGenerationsPerMonth",
] as const;

export type LimitKey = (typeof LIMIT_KEYS)[number];

const LIMIT_LABELS: Record<LimitKey, string> = {
  maxProjects: "projects",
  maxRendersPerMonth: "renders per month",
  maxAiGenerationsPerMonth: "AI generations per month",
};

/** Human-readable description of what a limit key counts. */
export function describeLimit(key: LimitKey): string {
  return LIMIT_LABELS[key];
}
