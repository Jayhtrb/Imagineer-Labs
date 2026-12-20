/**
 * Wave 1 planning helper: runs the real AI Director capability planner
 * (blueprint planning) and prints the selected capabilities/stage plan.
 * Usage: pnpm exec tsx scripts/wave1-blueprint.ts "<intent>" [durationSeconds] [aspectRatio] [outFile]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../src/lib/supabase/database.types";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
for (const file of [".secrets/supabase.env", ".secrets/app.env"]) {
  const full = path.join(ROOT, file);
  if (!existsSync(full)) continue;
  for (const line of readFileSync(full, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const i = t.indexOf("=");
    const k = t.slice(0, i).trim();
    const v = t
      .slice(i + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!(k in process.env)) process.env[k] = v;
  }
}

async function main() {
  const [intent, durationArg, aspectArg, outArg] = process.argv.slice(2);
  if (!intent) throw new Error("intent required");
  const raw = readFileSync(path.join(ROOT, ".secrets/guest-login.txt"), "utf8");
  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(raw)![0];
  const password = /^password=(.+)$/m.exec(raw)![1]!.trim();
  const db = createClient<Database>(
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data: auth, error } = await db.auth.signInWithPassword({ email, password });
  if (error || !auth.user) throw new Error("sign-in failed");
  const { data: membership } = await db
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", auth.user.id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!membership) throw new Error("no workspace");
  const { planBlueprint } = await import("@/lib/production/blueprints");
  const { record, catalogue } = await planBlueprint(db, {
    workspaceId: membership.workspace_id,
    userId: auth.user.id,
    intent,
    durationSeconds: durationArg ? Number(durationArg) : null,
    aspectRatio: aspectArg ?? null,
  });
  const b = record.blueprint;
  const summary = {
    blueprintId: record.id,
    title: b.title,
    format: b.format,
    capabilities: b.capabilities.map((c) => ({ id: c.entryId, name: c.name, source: c.source })),
    stagePlan: b.stagePlan.map((s) => ({
      key: s.key,
      type: s.type,
      capability: s.capability,
      dependsOn: s.dependsOn,
      input: s.input,
    })),
    models: b.models,
    notes: b.notes,
    missing: b.missingRequirements.map((m) => m.entryId),
    browserEnginesAvailable: catalogue.entries
      .filter(
        (e) =>
          e.id.endsWith(".motion") ||
          e.id.endsWith(".scene") ||
          e.id.endsWith(".animation") ||
          e.id === "hyperframes.render",
      )
      .map((e) => ({
        id: e.id,
        available: e.availability.available,
        reason: e.availability.reason ?? "",
      })),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (outArg) {
    writeFileSync(outArg, JSON.stringify({ summary, blueprint: b }, null, 2));
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
