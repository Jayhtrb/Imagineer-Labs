import "server-only";

import {
  CapabilityError,
  evaluateConnector,
  evaluateSkill,
  type EvaluationFinding,
  type EvaluationResult,
  type EvaluationStatus,
  type EvaluationTargetType,
} from "@imagineer/production";
import { listConnectors } from "@/lib/connectors/service";
import { listSkills } from "@/lib/skills/service";
import type { Database, Json } from "@/lib/supabase/database.types";
import type { DB } from "@/lib/video/service";

type EvaluationRow = Database["public"]["Tables"]["capability_evaluations"]["Row"];

export interface CapabilityEvaluationRecord {
  id: string;
  workspaceId: string;
  targetType: EvaluationTargetType;
  targetId: string;
  targetKey: string;
  targetName: string;
  status: EvaluationStatus;
  risk: "low" | "medium" | "high";
  recommendedStatus: "pending" | "rejected";
  findings: EvaluationFinding[];
  summary: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toRecord(row: EvaluationRow): CapabilityEvaluationRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    targetType: row.target_type as EvaluationTargetType,
    targetId: row.target_id,
    targetKey: row.target_key,
    targetName: row.target_name,
    status: row.status as EvaluationStatus,
    risk: row.risk as CapabilityEvaluationRecord["risk"],
    recommendedStatus: row.recommended_status as CapabilityEvaluationRecord["recommendedStatus"],
    findings: Array.isArray(row.findings) ? (row.findings as unknown as EvaluationFinding[]) : [],
    summary: row.summary ?? "",
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listCapabilityEvaluations(
  db: DB,
  workspaceId: string,
): Promise<CapabilityEvaluationRecord[]> {
  const { data, error } = await db
    .from("capability_evaluations")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false });
  if (error) throw new CapabilityError(error.message, true, "evaluation_list_failed");
  return (data ?? []).map(toRecord);
}

function resultPayload(result: EvaluationResult): {
  risk: "low" | "medium" | "high";
  findings: Json;
  recommended_status: "pending" | "rejected";
  summary: string;
} {
  return {
    risk: result.risk,
    findings: result.findings as unknown as Json,
    recommended_status: result.recommendedStatus,
    summary: result.summary.slice(0, 600),
  };
}

/**
 * Runs the static evaluator over every external capability (non-builtin skills
 * and MCP connectors) and records/refreshes PENDING evaluations. Human
 * decisions (approved/rejected) are never overwritten. Nothing is executed.
 */
export async function evaluateExternalCapabilities(
  db: DB,
  workspaceId: string,
  options: { refreshConnectors?: boolean } = {},
): Promise<{
  evaluated: number;
  refreshed: number;
  preserved: number;
  skippedConnectorRefresh: number;
}> {
  const existing = await listCapabilityEvaluations(db, workspaceId);
  const byKey = new Map(existing.map((row) => [row.targetKey, row]));
  const [skills, connectors] = await Promise.all([
    listSkills(db, workspaceId),
    listConnectors(db, workspaceId),
  ]);
  let evaluated = 0;
  let refreshed = 0;
  let preserved = 0;
  let skippedConnectorRefresh = 0;
  const now = new Date().toISOString();

  const save = async (
    targetType: EvaluationTargetType,
    targetId: string,
    targetKey: string,
    targetName: string,
    result: EvaluationResult,
    allowRefresh: boolean,
  ) => {
    const current = byKey.get(targetKey);
    const payload = resultPayload(result);
    if (!current) {
      const { error } = await db.from("capability_evaluations").insert({
        workspace_id: workspaceId,
        target_type: targetType,
        target_id: targetId,
        target_key: targetKey,
        target_name: targetName.slice(0, 160),
        status: "pending",
        risk: payload.risk,
        findings: payload.findings,
        recommended_status: payload.recommended_status,
        summary: payload.summary,
      });
      if (error) {
        throw new CapabilityError(
          `Could not record the capability evaluation: ${error.message}`,
          true,
          "evaluation_save_failed",
        );
      }
      evaluated += 1;
      return;
    }
    if (current.status !== "pending") {
      preserved += 1;
      return;
    }
    if (!allowRefresh) {
      skippedConnectorRefresh += 1;
      return;
    }
    const { error } = await db.from("capability_evaluations").update(payload).eq("id", current.id);
    if (error) {
      // RLS: only admins may update connector evaluations. Members can still
      // create pending evaluations; surface a clear message for refresh.
      skippedConnectorRefresh += 1;
      return;
    }
    refreshed += 1;
  };

  for (const skill of skills) {
    if (skill.source === "builtin") continue;
    const result = evaluateSkill({
      name: skill.name,
      kind: skill.kind,
      source: skill.source,
      description: skill.description,
      content: skill.content,
    });
    await save("skill", skill.id, `skill:${skill.id}`, skill.name, result, true);
  }
  for (const connector of connectors) {
    const result = evaluateConnector({
      name: connector.name,
      kind: connector.kind,
      config: connector.config,
      tools: connector.tools.map((tool) => ({ name: tool.name, description: tool.description })),
      status: connector.status,
      enabled: connector.enabled,
    });
    await save(
      "connector",
      connector.id,
      `connector:${connector.id}`,
      connector.name,
      result,
      options.refreshConnectors ?? false,
    );
  }
  void now;
  return { evaluated, refreshed, preserved, skippedConnectorRefresh };
}

/** Explicit human decision; never called by the evaluator itself. */
export async function reviewCapabilityEvaluation(
  db: DB,
  evaluationId: string,
  decision: "approved" | "rejected",
  reviewerUserId: string,
): Promise<CapabilityEvaluationRecord> {
  const { data: current, error: readError } = await db
    .from("capability_evaluations")
    .select("*")
    .eq("id", evaluationId)
    .maybeSingle();
  if (readError || !current) {
    throw new CapabilityError(
      "The capability evaluation could not be found.",
      false,
      "evaluation_not_found",
    );
  }
  const { data, error } = await db
    .from("capability_evaluations")
    .update({
      status: decision,
      reviewed_by: reviewerUserId,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", evaluationId)
    .select("*")
    .single();
  if (error || !data) {
    throw new CapabilityError(
      error?.message ?? "The capability evaluation could not be reviewed.",
      false,
      "evaluation_review_failed",
    );
  }
  return toRecord(data);
}
