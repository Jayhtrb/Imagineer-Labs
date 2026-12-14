/**
 * P2.1 end-to-end helper: plan + approve a real image+narration educational
 * blueprint and create its production run. Execution is done by the persistent
 * worker (and the render worker), never by this script.
 *
 * Usage (from apps/web, with server env + proxy as needed):
 *   NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/p21-image-e2e-create.ts [budgetJson] [toleranceSeconds]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
  const budget = process.argv[2] ? (JSON.parse(process.argv[2]) as Record<string, unknown>) : {};
  const tolerance =
    process.argv[3] !== undefined && Number.isFinite(Number(process.argv[3]))
      ? Number(process.argv[3])
      : undefined;
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("Supabase environment is not configured.");
  const db = createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let userId: string | null = null;
  for (const file of ["guest-login.txt", "owner-login.txt"]) {
    const login = readLogin(path.join(ROOT, ".secrets", file));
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
    .select("workspace_id, role")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!membership || !["member", "admin", "owner"].includes(membership.role)) {
    throw new Error("No workspace execution membership found.");
  }
  const workspaceId = membership.workspace_id;

  const { approveBlueprint, planBlueprint } = await import("@/lib/production/blueprints");
  const { startProduction } = await import("@/lib/production/service");

  const intent =
    "Create a 30-second educational video for YouTube that explains the water cycle for middle-school students using three vivid generated illustrations (one per scene) and friendly voiceover narration with subtitles. Each scene should have about 20 words of narration and roughly 9–10 seconds on screen so the final video stays close to 30 seconds.";
  const { record: blueprint } = await planBlueprint(db, {
    workspaceId,
    userId,
    intent,
    platform: "youtube",
    aspectRatio: "16:9",
    durationSeconds: 30,
  });
  const summary = {
    blueprintId: blueprint.id,
    title: blueprint.blueprint.title,
    selected: blueprint.blueprint.capabilities
      .filter((item) => item.type === "tool" || item.type === "engine")
      .map((item) => item.entryId),
    stages: blueprint.blueprint.stagePlan.map((stage) => stage.key),
    models: blueprint.blueprint.models.map((m) => ({
      role: m.role,
      provider: m.provider,
      model: m.model,
      productionGrade: m.productionGrade,
    })),
    fallbacks: blueprint.blueprint.fallbacks,
    missing: blueprint.blueprint.missingRequirements.map((item) => item.entryId),
  };
  console.log(JSON.stringify(summary, null, 2));
  await approveBlueprint(db, workspaceId, blueprint.id);
  const stageTypes = new Set(blueprint.blueprint.stagePlan.map((stage) => stage.type));
  const brief: Record<string, unknown> = {
    topic: intent.slice(0, 480),
    creativeBrief: [
      intent,
      blueprint.blueprint.summary,
      blueprint.blueprint.creativeDirection.styleNotes,
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 5000),
    platform: blueprint.blueprint.format.platform,
    aspectRatio: blueprint.blueprint.format.aspectRatio,
    durationSeconds: blueprint.blueprint.format.durationSeconds,
    durationToleranceSeconds: tolerance,
    includeImages: stageTypes.has("assets"),
    includeNarration: stageTypes.has("narration"),
    includeResearch: false,
    includeSceneProduction: false,
    autopilot: true,
    channelProfileId: blueprint.channelProfileId ?? undefined,
  };
  const started = await startProduction(db, {
    workspaceId,
    userId,
    brief,
    blueprintId: blueprint.id,
    budget,
  });
  const output = {
    workspaceId,
    userId,
    blueprintId: blueprint.id,
    runId: started.runId,
    projectId: started.projectId,
    budget,
    durationToleranceSeconds: tolerance ?? null,
    summary,
    createdAt: new Date().toISOString(),
  };
  writeFileSync("/tmp/p21-demo.json", JSON.stringify(output, null, 2));
  console.log(
    JSON.stringify({
      runId: started.runId,
      projectId: started.projectId,
      blueprintId: blueprint.id,
    }),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
