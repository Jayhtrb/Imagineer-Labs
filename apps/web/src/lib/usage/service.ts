import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { PLAN_LIMITS, describeLimit, type LimitKey, type PlanTier } from "./plans";

/**
 * Plan-limit data access. All reads run under the caller's Supabase session,
 * so RLS and the role checks inside the RPCs remain the authorization
 * boundary. Limits are enforced in the application layer and mirrored by the
 * existing database hard backstops.
 */

export type DB = SupabaseClient<Database>;

/** Thrown by {@link assertWithinPlan} when a limit would be exceeded. */
export class UsageLimitError extends Error {
  constructor(
    message: string,
    readonly key: LimitKey,
    readonly tier: PlanTier,
    readonly limit: number,
  ) {
    super(message);
    this.name = "UsageLimitError";
  }
}

/** Returns the workspace's plan tier, defaulting to "free" when unset or unreadable. */
export async function getWorkspacePlan(db: DB, workspaceId: string): Promise<PlanTier> {
  const { data, error } = await db.rpc("get_workspace_plan", { p_workspace_id: workspaceId });
  if (error) return "free";
  const tier = data as PlanTier | null;
  return tier === "pro" || tier === "scale" ? tier : "free";
}

export interface UsageCounts {
  projects: number;
  rendersThisMonth: number;
  aiThisMonth: number;
}

/** Current usage against the plan limits (projects total; renders/AI this calendar month). */
export async function getUsageCounts(db: DB, workspaceId: string): Promise<UsageCounts> {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

  const [projects, renders, ai] = await Promise.all([
    db
      .from("projects")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId),
    db
      .from("render_jobs")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .gte("created_at", monthStart),
    db
      .from("api_usage_events")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .gte("created_at", monthStart)
      .not("operation", "like", "connection_test%"),
  ]);

  return {
    projects: projects.count ?? 0,
    rendersThisMonth: renders.count ?? 0,
    aiThisMonth: ai.count ?? 0,
  };
}

/**
 * Enforces a plan limit for the workspace, throwing {@link UsageLimitError}
 * when the current usage meets or exceeds a finite limit. `-1` is unlimited.
 */
export async function assertWithinPlan(db: DB, workspaceId: string, key: LimitKey): Promise<void> {
  const tier = await getWorkspacePlan(db, workspaceId);
  const limit = PLAN_LIMITS[tier][key];
  if (limit === -1) return;

  const counts = await getUsageCounts(db, workspaceId);
  const current =
    key === "maxProjects"
      ? counts.projects
      : key === "maxRendersPerMonth"
        ? counts.rendersThisMonth
        : counts.aiThisMonth;

  if (current >= limit) {
    throw new UsageLimitError(
      `Your ${tier} plan allows up to ${limit} ${describeLimit(key)}. Upgrade to continue.`,
      key,
      tier,
      limit,
    );
  }
}
