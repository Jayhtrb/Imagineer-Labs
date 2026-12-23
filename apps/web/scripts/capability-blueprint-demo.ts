/**
 * P1 Intent → Capability Intelligence demo.
 *
 * Runs against the real hosted workspace + API Hub:
 *   static evaluation of external capabilities (pending review only) →
 *   live unified capability catalogue → AI Director intent analysis for five
 *   briefs (2D animated explainer, cinematic 3D documentary, character-driven
 *   story, diagram-heavy educational, voiceover-driven movie review) →
 *   validated, persisted capability blueprints → start a P0 production from
 *   one blueprint and advance one bounded orchestrator batch.
 *
 * Usage (from apps/web):
 *   NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/capability-blueprint-demo.ts
 */
import { readFileSync, existsSync, writeFileSync } from "node:fs";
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

const logLines: string[] = [];
function log(message: string): void {
  logLines.push(message);
  console.log(message);
}

interface Scenario {
  key: string;
  intent: string;
  platform: string;
  aspectRatio: string;
  durationSeconds: number;
}

const SCENARIOS: Scenario[] = [
  {
    key: "explainer-2d",
    intent:
      "Make a 45-second 2D animated explainer for a vertical social video that teaches how neural networks learn from examples. Use animated 2D motion and illustration-style scene visuals with a friendly voiceover. If reusable animated explainer templates are available, consider them. It should feel lively and kinetic.",
    platform: "youtube_shorts",
    aspectRatio: "9:16",
    durationSeconds: 45,
  },
  {
    key: "cinematic-3d-documentary",
    intent:
      "Make a 90-second cinematic 3D documentary-style video about the fall of the Roman Empire for YouTube. It needs a filmic look with 3D/browser-rendered scenes or motion clips, archival research for historical accuracy, cinematic stills as a fallback, dramatic narration and a score.",
    platform: "youtube",
    aspectRatio: "16:9",
    durationSeconds: 90,
  },
  {
    key: "character-story",
    intent:
      "Create a 60-second character-driven storytelling video where a curious kid and a wise robot talk about failure and learning. Their dialogue should carry the story; keep the character designs consistent across shots and reuse existing character reference assets from the workspace asset library if available. It needs character animation if possible, and separate voices for both characters.",
    platform: "youtube",
    aspectRatio: "16:9",
    durationSeconds: 60,
  },
  {
    key: "diagram-heavy-educational",
    intent:
      "Make a 60-second educational video explaining how a bill becomes a law, built around step-by-step diagrams that reveal each stage as labelled boxes and connectors. Do not use generated image scenes; the diagrams should be native vector/shape graphics with narration. Use automatic diagram generation if it is available.",
    platform: "linkedin",
    aspectRatio: "16:9",
    durationSeconds: 60,
  },
  {
    key: "voiceover-movie-review",
    intent:
      "Produce a 75-second voiceover-driven movie review of a classic science-fiction film for YouTube. The voiceover should lead; use supporting film-style stills. Research the film's background and analyse the movie's scenes if possible, and use clips or a score if available. Keep the focus on commentary and opinion.",
    platform: "youtube",
    aspectRatio: "16:9",
    durationSeconds: 75,
  },
];

async function main(): Promise<void> {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("Supabase environment is not configured.");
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
      log(`Signed in as ${candidate.email.replace(/(..).*@/, "$1***@")}`);
      break;
    }
    log(`Sign-in failed: ${authError?.message ?? "no user"}`);
  }
  if (!userId) throw new Error("No demo account could sign in.");
  const { data: membership } = await db
    .from("workspace_members")
    .select("workspace_id, role")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!membership) throw new Error("No workspace membership found.");
  const workspaceId = membership.workspace_id;
  log(`Workspace ${workspaceId} (role ${membership.role})`);

  const { evaluateExternalCapabilities } = await import("@/lib/production/evaluations");
  const catalogueLib = await import("@/lib/production/catalogue");
  const { approveBlueprint, getBlueprintRecord, planBlueprint } =
    await import("@/lib/production/blueprints");
  const { startProduction, advanceProductionRun } = await import("@/lib/production/service");
  const { validateBlueprint } = await import("@imagineer/production");

  // 1. Static evaluation of external capabilities. Records pending reviews only.
  const evaluation = await evaluateExternalCapabilities(db, workspaceId, {
    refreshConnectors: false,
  });
  log(
    `Static evaluation: ${evaluation.evaluated} new, ${evaluation.refreshed} refreshed, ${evaluation.preserved} human decisions preserved, ${evaluation.skippedConnectorRefresh} connector refreshes skipped. Nothing was auto-approved or executed.`,
  );

  // 2. Live unified catalogue snapshot.
  const catalogue = await catalogueLib.loadCapabilityCatalogue(db, workspaceId);
  log(
    `Catalogue: ${catalogue.entries.length} entries — ${Object.entries(catalogue.counts)
      .map(([type, count]) => `${type}:${count}`)
      .join(
        ", ",
      )}; available ${catalogue.entries.filter((item) => item.availability.available).length}, unavailable ${catalogue.entries.filter((item) => !item.availability.available).length}`,
  );

  // 3. Five intents → blueprints.
  const results: Array<Record<string, unknown>> = [];
  for (const scenario of SCENARIOS) {
    const started = Date.now();
    const { record } = await planBlueprint(db, {
      workspaceId,
      userId,
      intent: scenario.intent,
      platform: scenario.platform,
      aspectRatio: scenario.aspectRatio,
      durationSeconds: scenario.durationSeconds,
    });
    const blueprint = record.blueprint;
    const errors = validateBlueprint(blueprint);
    if (errors.length > 0) {
      throw new Error(`Blueprint ${scenario.key} failed validation: ${errors.join(" ")}`);
    }
    const core = new Set([
      "brief.compile",
      "script.compile",
      "storyboard.compile",
      "composition.assemble",
      "text.generate",
      "video.render",
      "qa.verify",
      "delivery.package",
      "workflow.native-production",
    ]);
    const selectedTools = blueprint.capabilities
      .filter(
        (item) =>
          (item.type === "tool" || item.type === "engine" || item.type === "workflow") &&
          !core.has(item.entryId),
      )
      .map((item) => item.entryId);
    const skills = blueprint.capabilities
      .filter((item) => item.type === "skill")
      .map((item) => `${item.entryId.replace("skill:", "").slice(0, 8)}:${item.name}`);
    const models = blueprint.models.map(
      (binding) => `${binding.role}=${binding.provider}:${binding.model}`,
    );
    const missing = blueprint.missingRequirements.map((item) => item.entryId);
    const selected = blueprint.capabilities.map((item) => item.entryId).sort();
    log("");
    log(
      `── ${scenario.key} — blueprint ${record.id} (${Math.round((Date.now() - started) / 1000)}s)`,
    );
    log(`   title: ${blueprint.title}`);
    log(`   selected (non-core tools): ${selectedTools.join(", ") || "(none)"}`);
    log(`   skills: ${skills.join("; ") || "(none)"}`);
    log(`   models: ${models.join("; ") || "(none)"}`);
    log(`   missing: ${missing.join(", ") || "(none)"}`);
    log(`   stages: ${blueprint.stagePlan.map((stage) => stage.key).join(" → ")}`);
    log(
      `   direction: visualMode=${blueprint.creativeDirection.visualMode}, motion=${blueprint.creativeDirection.motionProfile}, layout=${blueprint.creativeDirection.layout}, narration=${blueprint.creativeDirection.narrationMode}`,
    );
    log(
      `   cost: ${blueprint.estimatedCost.totalUsd === null ? `not fully estimable (${blueprint.estimatedCost.unpricedCount} unpriced, known subtotal $${blueprint.estimatedCost.knownSubtotalUsd})` : `$${blueprint.estimatedCost.totalUsd}`}; director ${blueprint.director.model ?? "?"} · ${blueprint.director.usage.reduce((sum, usage) => sum + (usage.input ?? 0) + (usage.output ?? 0), 0)} tokens`,
    );
    results.push({
      key: scenario.key,
      blueprintId: record.id,
      title: blueprint.title,
      intent: blueprint.intent,
      selected,
      selectedTools,
      skills,
      models,
      missing,
      stagePlan: blueprint.stagePlan,
      creativeDirection: blueprint.creativeDirection,
      cost: blueprint.estimatedCost,
      estimator: blueprint.director,
    });
  }

  // 4. Distinctness report (selected capability ids per intent).
  const signatures = results.map((result) => (result as { selected: string[] }).selected.join("|"));
  const distinct = new Set(signatures).size;
  log("");
  log(`Distinct selected-capability sets across the 5 intents: ${distinct}/5`);
  const toolSignatures = results.map((result) => {
    const data = result as { selectedTools: string[]; skills: string[]; models: string[] };
    return [
      ...data.selectedTools,
      ...data.skills.map((s) => `skill:${s.split(":")[0]}`),
      ...data.models,
    ]
      .sort()
      .join("|");
  });
  log(`Distinct selection signatures including skills/models: ${new Set(toolSignatures).size}/5`);
  const profileSignatures = results.map((result) => {
    const data = result as {
      selectedTools: string[];
      skills: string[];
      models: string[];
      missing: string[];
      creativeDirection: Record<string, string>;
    };
    return JSON.stringify({
      tools: [...data.selectedTools].sort(),
      skills: data.skills,
      models: [...data.models].sort(),
      gaps: [...data.missing].sort(),
      direction: [
        data.creativeDirection.visualMode,
        data.creativeDirection.motionProfile,
        data.creativeDirection.layout,
        data.creativeDirection.narrationMode,
      ],
    });
  });
  log(
    `Distinct intent selection profiles (tools + skills + models + gaps + direction): ${new Set(profileSignatures).size}/5`,
  );

  // 5. Create one P0 production from the diagram blueprint and advance one bounded batch.
  const diagram = results.find((result) => result.key === "diagram-heavy-educational") as
    { blueprintId: string } | undefined;
  let runInfo: Record<string, unknown> | null = null;
  if (diagram && process.env.SKIP_PRODUCTION !== "1") {
    const record = await getBlueprintRecord(db, workspaceId, diagram.blueprintId);
    if (record) {
      const approved = await approveBlueprint(db, workspaceId, record.id);
      const blueprint = approved.blueprint;
      const stageTypes = new Set(blueprint.stagePlan.map((stage) => stage.type));
      const brief: Record<string, unknown> = {
        topic: blueprint.intent.slice(0, 480),
        creativeBrief: [blueprint.intent, blueprint.summary, blueprint.creativeDirection.styleNotes]
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 5000),
        platform: blueprint.format.platform,
        aspectRatio: blueprint.format.aspectRatio,
        durationSeconds: blueprint.format.durationSeconds,
        includeImages: stageTypes.has("assets"),
        includeNarration: stageTypes.has("narration"),
        includeResearch: false,
        includeSceneProduction: false,
        autopilot: true,
        channelProfileId: record.channelProfileId ?? undefined,
      };
      const started = await startProduction(db, {
        workspaceId,
        userId,
        brief,
        blueprintId: record.id,
      });
      log("");
      log(
        `Created production ${started.runId} from blueprint ${record.id} (project ${started.projectId}).`,
      );
      const { data: stages } = await db
        .from("production_stages")
        .select("stage_key, capability, input, status")
        .eq("run_id", started.runId)
        .order("position", { ascending: true });
      log(
        `Persisted stages: ${(stages ?? [])
          .map(
            (stage) =>
              `${stage.stage_key}(${stage.capability}${Object.keys((stage.input ?? {}) as Record<string, unknown>).length ? ` input=${JSON.stringify(stage.input)}` : ""})`,
          )
          .join(" | ")}`,
      );
      // One bounded autopilot batch (runs up to 4 stage actions). No images stage in this blueprint.
      const advanced = await advanceProductionRun(db, started.runId, userId);
      log(
        `Autopilot batch: run status ${advanced.status}, progress ${Math.round(advanced.progress * 100)}%.`,
      );
      const { data: after } = await db
        .from("production_stages")
        .select("stage_key, status, error")
        .eq("run_id", started.runId)
        .order("position", { ascending: true });
      log(
        `Stages after batch: ${(after ?? []).map((stage) => `${stage.stage_key}:${stage.status}${stage.error ? `(${stage.error})` : ""}`).join(", ")}`,
      );
      runInfo = {
        runId: started.runId,
        projectId: started.projectId,
        status: advanced.status,
        stages: after,
      };
    }
  }

  const card = catalogue.entries.filter(
    (entry) =>
      entry.type === "engine" ||
      entry.type === "tool" ||
      entry.type === "skill" ||
      entry.type === "workflow" ||
      entry.type === "integration",
  );
  const out = {
    workspaceId,
    catalogue: {
      counts: catalogue.counts,
      available: catalogue.entries
        .filter((item) => item.availability.available)
        .map((item) => item.id),
      unavailable: catalogue.entries
        .filter((item) => !item.availability.available)
        .map((item) => ({
          id: item.id,
          type: item.type,
          reason: item.availability.reason,
          alternatives: item.alternatives,
        })),
    },
    evaluation,
    blueprints: results,
    runInfo,
  };
  const file = `/tmp/capability-blueprints-${Date.now()}.json`;
  writeFileSync(file, JSON.stringify(out, null, 2));
  log("");
  log(`Saved ${file}`);
  void card;
  log(evaluation ? "" : "");
}

main().catch((error) => {
  console.error(error);
  if (logLines.length > 0) writeFileSync("/tmp/capability-blueprint-demo.log", logLines.join("\n"));
  process.exit(1);
});
