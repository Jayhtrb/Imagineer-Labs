/**
 * End-to-end production demo (P0 Production Intelligence Foundation).
 *
 * Runs the real workflow against the configured Supabase project and API Hub
 * providers:
 *   channel profile -> AI Director plan + storyboard -> capability selection ->
 *   persisted stages (brief, script, storyboard, images, editing, narration,
 *   render, QA, delivery) -> AWAITING REVIEW package.
 *
 * Usage (from apps/web):
 *   node --conditions=react-server --import tsx scripts/production-demo.ts
 *
 * Secrets are read from <repo>/.secrets/{supabase.env,app.env,owner-login.txt}.
 */
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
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

function maskEmail(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 2)}***@${domain}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const LOG_FILE = "/tmp/production-demo.log";
mkdirSync(path.dirname(LOG_FILE), { recursive: true });
const logLines: string[] = [];
function log(message: string): void {
  logLines.push(message);
  console.log(message);
}

async function main(): Promise<void> {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("Supabase environment is not configured.");
  // Prefer explicit DEMO_EMAIL/DEMO_PASSWORD, then owner-login.txt, then guest-login.txt.
  const candidates: Array<{ email: string; password: string }> = [];
  if (process.env.DEMO_EMAIL && process.env.DEMO_PASSWORD) {
    candidates.push({ email: process.env.DEMO_EMAIL, password: process.env.DEMO_PASSWORD });
  }
  for (const file of ["owner-login.txt", "guest-login.txt"]) {
    const login = readLogin(path.join(ROOT, ".secrets", file));
    if (login) candidates.push(login);
  }

  const db = createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let userId: string | null = null;
  for (const candidate of candidates) {
    const { data: auth, error: authError } = await db.auth.signInWithPassword(candidate);
    if (!authError && auth.user) {
      userId = auth.user.id;
      log(`Signed in as ${maskEmail(candidate.email)}`);
      break;
    }
    log(`Sign-in failed for ${maskEmail(candidate.email)}: ${authError?.message ?? "no user"}`);
  }
  if (!userId) throw new Error("No demo account could sign in. Set DEMO_EMAIL / DEMO_PASSWORD.");
  const { data: membership } = await db
    .from("workspace_members")
    .select("workspace_id, role, workspaces(name, slug)")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!membership) throw new Error("No workspace membership found.");
  const workspaceId = membership.workspace_id;
  const workspaceName =
    (membership.workspaces as unknown as { name: string } | null)?.name ?? workspaceId;
  log(`Workspace: ${workspaceName} (${workspaceId}); user role ${membership.role}`);

  const profiles = await import("@/lib/production/profiles");
  const service = await import("@/lib/production/service");

  // 1. Channel profile (versioned + explicitly approved).
  let profile = await profiles.getLatestApprovedProfile(db, workspaceId);
  if (!profile || profile.slug !== "ai-explained") {
    const draft = await profiles.createChannelProfileDraft(db, {
      workspaceId,
      name: "AI Explained",
      slug: "ai-explained",
      content: {
        identity:
          "AI Explained makes artificial intelligence clear, accurate and useful for curious beginners.",
        audience:
          "Curious beginners and early-career professionals with no machine-learning background.",
        tone: "Clear, warm, evidence-led and never hyped.",
        language: "en",
        defaultPlatform: "youtube",
        defaultDurationSeconds: 60,
        aspectRatio: "16:9",
        visualStyle: {
          palette: ["#0b1220", "#ff5a36", "#ffffff"],
          motion: "Calm slides and short fades; no whip pans.",
          typography: "Bold geometric sans with generous line spacing.",
          notes:
            "Editorial 3D-style illustrations, deep navy scenes, warm coral accent lighting, one clear focal subject.",
        },
        narration: {
          enabled: true,
          connectionId: null,
          voiceId: null,
          voiceName: null,
          modelId: null,
          pace: "measured",
          notes: "Warm, unhurried and clear; explain like a thoughtful teacher.",
        },
        formats: [],
        recurringAssets: [],
        rules: [
          "Explain with one concrete analogy in every video.",
          "Never use clickbait or fear-based hooks.",
          "End every video with a one-sentence takeaway.",
        ],
      },
    });
    profile = await profiles.approveChannelProfile(db, draft.id, userId);
    log(
      `Channel profile created and approved: ${profile.name} v${profile.version} (${profile.id})`,
    );
  } else {
    log(`Reusing approved channel profile: ${profile.name} v${profile.version} (${profile.id})`);
  }

  // 2. Start the production (AI Director plans; stages are persisted).
  const started = await service.startProduction(db, {
    workspaceId,
    userId,
    brief: {
      topic: "How artificial intelligence works",
      creativeBrief:
        "Create a 60-second educational video explaining how artificial intelligence works for curious beginners. Use one clear analogy, cover data/training, models and inference, and end with a takeaway.",
      channelProfileId: profile.id,
      platform: "youtube",
      durationSeconds: 60,
      includeImages: true,
      includeNarration: true,
      includeResearch: false,
      includeSceneProduction: true, // deliberately requested; unavailable today, so its stage is skipped
      autopilot: true,
    },
  });
  const { runId } = started;
  log(`Production run created: ${runId} (project ${started.projectId})`);

  // 3. Autopilot: advance the persisted workflow until terminal.
  let lastLine = "";
  const startedAt = Date.now();
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const result = await service.advanceProductionRun(db, runId, userId);
    const line = `${result.status} progress=${result.progress} executed=[${result.executed.join(",")}] waiting=[${result.waiting.join(",")}]`;
    if (line !== lastLine) {
      log(`[${String(Math.round((Date.now() - startedAt) / 1000)).padStart(3, " ")}s] ${line}`);
      lastLine = line;
    }
    if (["awaiting_review", "failed", "canceled", "missing"].includes(result.status)) break;
    await sleep(result.status === "locked" ? 2500 : 1500);
  }

  const detail = await service.getProductionRunDetail(db, runId);
  if (!detail) throw new Error("Production run disappeared before reporting.");
  const report = {
    runId,
    title: detail.run.title,
    status: detail.run.status,
    error: detail.run.error,
    profile: detail.profile ? `${detail.profile.name} v${detail.profile.version}` : null,
    director: detail.run.plan?.director
      ? {
          mode: detail.run.plan.director.mode,
          model: detail.run.plan.director.model,
          llm: detail.run.plan.director.llm,
          notes: detail.run.plan.director.notes,
          usage: detail.run.plan.director.usage,
          costUsd: detail.run.plan.director.costUsd,
        }
      : null,
    storyboard: detail.run.storyboard
      ? {
          scenes: detail.run.storyboard.scenes.length,
          totalDurationSeconds: detail.run.storyboard.totalDurationSeconds,
          titles: detail.run.storyboard.scenes.map((scene) => scene.title),
        }
      : null,
    stages: detail.stages.map((stage) => ({
      key: stage.key,
      type: stage.type,
      capability: stage.capability,
      required: stage.required,
      status: stage.status,
      attempt: stage.attempt,
      provider: stage.provider,
      model: stage.model,
      durationMs: stage.durationMs,
      costUsd: stage.costUsd,
      error: stage.error,
      skippedReason:
        stage.status === "skipped"
          ? (stage.output as { reason?: string } | null)?.reason
          : undefined,
      usage: stage.usage,
    })),
    deliverables: detail.run.deliverables.map((item) => ({
      kind: item.kind,
      title: item.title,
      path: item.path,
      renderJobId: item.renderJobId,
      assetId: item.assetId,
    })),
    renderJobId: detail.stages.find((stage) => stage.type === "render")?.output?.jobId ?? null,
    outputPath: detail.stages.find((stage) => stage.type === "render")?.output?.outputPath ?? null,
    assets: detail.assets.map((asset) => ({
      kind: asset.kind,
      name: asset.name,
      storageBucket: asset.storage_bucket,
      storagePath: asset.storage_path,
      libraryAssetId: asset.library_asset_id,
    })),
    usage: detail.usage,
    totalCostUsd: detail.totalCostUsd,
    retries: detail.retries,
    totalDurationMs: detail.totalDurationMs,
    eventCount: detail.events.length,
    videoUrlPresent: Boolean(detail.videoUrl),
    events: detail.events.map((event) => ({
      at: event.createdAt,
      level: event.level,
      type: event.type,
      stageKey: event.stageKey,
      message: event.message,
    })),
  };
  const reportPath = `/tmp/production-demo-${runId}.json`;
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  writeFileSync(LOG_FILE, logLines.join("\n"));
  console.log("\n=== DEMO REPORT ===");
  console.log(
    JSON.stringify(
      {
        runId,
        title: report.title,
        status: report.status,
        error: report.error,
        profile: report.profile,
        directorModel: report.director?.model,
        storyboard: report.storyboard,
        stages: report.stages.map((stage) => ({
          key: stage.key,
          status: stage.status,
          attempt: stage.attempt,
          provider: stage.provider,
          model: stage.model,
          error: stage.error,
          skippedReason: stage.skippedReason,
        })),
        deliverables: report.deliverables.map((item) => ({
          kind: item.kind,
          title: item.title,
          path: item.path,
        })),
        renderJobId: report.renderJobId,
        outputPath: report.outputPath,
        assets: report.assets.length,
        usage: report.usage,
        totalCostUsd: report.totalCostUsd,
        retries: report.retries,
        eventCount: report.eventCount,
        videoUrlPresent: report.videoUrlPresent,
        reportPath,
      },
      null,
      2,
    ),
  );
  if (detail.run.status !== "awaiting_review") {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("DEMO FAILED:", error instanceof Error ? error.message : error);
  if (error instanceof Error && error.stack)
    console.error(error.stack.split("\n").slice(0, 8).join("\n"));
  process.exitCode = 1;
});
