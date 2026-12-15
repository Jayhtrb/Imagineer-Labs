/**
 * P2 acceptance helper: small member-session driver for blueprint/production
 * actions used by the live runtime tests (start from a blueprint, regenerate
 * or retry a stage, cancel, inspect status). The browser is not involved and
 * the persistent worker performs all execution.
 *
 * Usage (from apps/web):
 *   NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/p2-runtime-actions.ts <command> ...
 * Commands:
 *   status <runId>
 *   regenerate <runId> <stageKey>
 *   retry <runId> <stageKey>
 *   cancel <runId>
 *   replan <runId>
 *   start <blueprintId> [budgetJson] [topicOverride] [durationToleranceSeconds]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../src/lib/supabase/database.types";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function loadEnvFile(file: string): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    const value = trimmed
      .slice(index + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT, ".secrets/supabase.env"));
loadEnvFile(path.join(ROOT, ".secrets/app.env"));

function readLogin(file: string): { email: string; password: string } | null {
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, "utf8");
  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(raw)?.[0];
  const password = /^password=(.+)$/m.exec(raw)?.[1]?.trim();
  return email && password ? { email, password } : null;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("Supabase environment is not configured.");
  const db = createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let userId: string | null = null;
  for (const name of ["guest-login.txt", "owner-login.txt"]) {
    const login = readLogin(path.join(ROOT, ".secrets", name));
    if (!login) continue;
    const { data, error } = await db.auth.signInWithPassword(login);
    if (!error && data.user) {
      userId = data.user.id;
      break;
    }
  }
  if (!userId) throw new Error("No demo account could sign in.");
  const { data: membership } = await db
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!membership) throw new Error("No workspace membership found.");
  const workspaceId = membership.workspace_id;

  const service = await import("@/lib/production/service");
  const blueprints = await import("@/lib/production/blueprints");

  if (command === "status") {
    const runId = args[0]!;
    const detail = await service.getProductionRunDetail(db, runId);
    if (!detail) throw new Error("Run not found.");
    console.log(
      JSON.stringify(
        {
          runId,
          status: detail.run.status,
          currentStage: detail.run.currentStage,
          progress: detail.run.progress,
          error: detail.run.error,
          retries: detail.retries,
          totalCostUsd: detail.totalCostUsd,
          budget: detail.run.budget,
          deliverables: detail.run.deliverables,
          stages: detail.stages.map((stage) => ({
            key: stage.key,
            status: stage.status,
            attempt: stage.attempt,
            error: stage.error,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }
  if (command === "regenerate" || command === "retry") {
    const [runId, stageKey] = args;
    if (!runId || !stageKey) throw new Error("runId and stageKey are required.");
    const result =
      command === "regenerate"
        ? await service.regenerateProductionStage(db, runId, stageKey)
        : await service.retryProductionStage(db, runId, stageKey);
    console.log(JSON.stringify(result));
    return;
  }
  if (command === "cancel") {
    const runId = args[0]!;
    await service.cancelProductionRun(db, runId, userId);
    console.log(JSON.stringify({ ok: true }));
    return;
  }
  if (command === "approve") {
    const blueprintId = args[0]!;
    const record = await blueprints.approveBlueprint(db, workspaceId, blueprintId);
    console.log(JSON.stringify({ blueprintId, status: record.status }));
    return;
  }
  if (command === "replan") {
    const runId = args[0]!;
    const { replanFailedProductionRun } = await import("@/lib/production/worker-runtime");
    const result = await replanFailedProductionRun(db, runId);
    console.log(JSON.stringify(result));
    return;
  }
  if (command === "approve") {
    const blueprintId = args[0]!;
    const record = await blueprints.approveBlueprint(db, workspaceId, blueprintId);
    console.log(JSON.stringify({ ok: true, status: record.status }));
    return;
  }
  if (command === "start") {
    const blueprintId = args[0]!;
    const budget = args[1] ? (JSON.parse(args[1]) as Record<string, unknown>) : {};
    const tolerance =
      args[3] !== undefined && Number.isFinite(Number(args[3])) && Number(args[3]) >= 0
        ? Number(args[3])
        : undefined;
    const record = await blueprints.getBlueprintRecord(db, workspaceId, blueprintId);
    if (!record) throw new Error("Blueprint not found.");
    const blueprint = record.blueprint;
    const stageTypes = new Set(blueprint.stagePlan.map((stage) => stage.type));
    const intent = blueprint.intent;
    const brief: Record<string, unknown> = {
      topic: args[2] || intent.slice(0, 480),
      creativeBrief: [intent, blueprint.summary, blueprint.creativeDirection.styleNotes]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 5000),
      platform: blueprint.format.platform,
      aspectRatio: blueprint.format.aspectRatio,
      durationSeconds: blueprint.format.durationSeconds,
      durationToleranceSeconds: tolerance,
      includeImages: stageTypes.has("assets"),
      includeNarration: stageTypes.has("narration"),
      includeResearch: false,
      includeSceneProduction: false,
      autopilot: true,
    };
    const started = await service.startProduction(db, {
      workspaceId,
      userId,
      brief,
      blueprintId: record.id,
      budget,
    });
    console.log(JSON.stringify({ ...started, blueprintId: record.id, budget }));
    return;
  }
  throw new Error(`Unknown command: ${command ?? "(none)"}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
