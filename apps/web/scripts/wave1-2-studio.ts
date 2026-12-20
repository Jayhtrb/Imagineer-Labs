/**
 * Wave 1.2 AI Browser Studio acceptance driver (member-session, real workers).
 *
 * Usage (from apps/web):
 *   NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/wave1-2-studio.ts <command> ...
 * Commands:
 *   create-template <templateId> <name> [durationSeconds] [inspect=1]
 *   inspect <versionId>
 *   render <projectId> <versionId>
 *   ai-create <kind> <prompt> [name] [durationSeconds] [renderFinal=1]
 *   ai-edit <projectId> <baseVersionId|-> <prompt>
 *   manual-edit <projectId> <versionId> <find> <replace> [label]
 *   set-mode <projectId> <ai|manual>
 *   handoff <projectId> [versionId]
 *   status <runId>
 *   projects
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

  const service = await import("@/lib/browser-studio/service");
  const agent = await import("@/lib/browser-studio/agent");
  const handoff = await import("@/lib/browser-studio/handoff");
  const prod = await import("@/lib/production/service");

  if (command === "create-template") {
    const [templateId, name, duration, inspect = "1"] = args;
    if (!templateId || !name)
      throw new Error("create-template <templateId> <name> [durationSeconds] [inspect]");
    const created = await service.createStudioProjectFromTemplate(db, {
      workspaceId,
      userId,
      name,
      templateId,
      durationSeconds: duration ? Number(duration) : undefined,
      queuePreview: true,
    });
    let inspection: unknown = null;
    if (inspect === "1") {
      const result = await service.inspectStudioVersion(db, {
        workspaceId,
        versionId: created.versionId,
        force: false,
        timeoutMs: 120000,
      });
      inspection = { diagnostics: result.diagnostics, storagePath: result.storagePath };
    }
    console.log(JSON.stringify({ action: "create-template", ...created, inspection }, null, 2));
    return;
  }

  if (command === "inspect") {
    const versionId = args[0];
    if (!versionId) throw new Error("inspect <versionId>");
    const result = await service.inspectStudioVersion(db, {
      workspaceId,
      versionId,
      force: true,
      timeoutMs: 120000,
    });
    console.log(
      JSON.stringify(
        {
          action: "inspect",
          versionId,
          diagnostics: result.diagnostics,
          storagePath: result.storagePath,
          version: {
            previewStatus: result.version.preview_status,
            previewStoragePath: result.version.preview_storage_path,
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "render") {
    const [projectId, versionId] = args;
    if (!projectId || !versionId) throw new Error("render <projectId> <versionId>");
    const result = await service.renderStudioVersionClip(db, {
      workspaceId,
      versionId,
      force: true,
      timeoutMs: 600000,
    });
    await db
      .from("browser_studio_projects")
      .update({ status: "ready" })
      .eq("id", projectId)
      .eq("workspace_id", workspaceId);
    console.log(
      JSON.stringify(
        {
          action: "render",
          projectId,
          versionId,
          jobId: result.jobId,
          storagePath: result.storagePath,
          mediaProbe: result.mediaProbe,
          clipStatus: result.version.clip_status,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "ai-create") {
    const [kind, prompt, name, duration, renderFinal = "1"] = args;
    if (!kind || !prompt)
      throw new Error("ai-create <kind> <prompt> [name] [durationSeconds] [renderFinal]");
    const result = await agent.runBrowserStudioAgent(db, {
      workspaceId,
      userId,
      mode: "generate",
      prompt,
      kind: kind === "-" ? undefined : kind,
      titleHint: name && name !== "-" ? name : undefined,
      durationSeconds: duration ? Number(duration) : undefined,
      maxRepairs: 2,
      renderFinal: renderFinal === "1",
    });
    console.log(
      JSON.stringify(
        {
          action: "ai-create",
          projectId: result.projectId,
          versionId: result.versionId,
          agentRunId: result.agentRunId,
          inspections: result.inspections,
          repairs: result.repairs,
          diagnostics: result.diagnostics,
          renderedClip: result.renderedClip,
          report: result.report,
          notes: result.notes,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "ai-edit") {
    const [projectId, baseVersionId, prompt] = args;
    if (!projectId || !baseVersionId || !prompt)
      throw new Error("ai-edit <projectId> <baseVersionId|-> <prompt>");
    const bundle = await service.getStudioProject(db, workspaceId, projectId);
    if (!bundle) throw new Error("Project not found.");
    if (bundle.project.control_mode !== "ai") {
      await service.setStudioControlMode(db, { workspaceId, projectId, mode: "ai" });
    }
    const result = await agent.runBrowserStudioAgent(db, {
      workspaceId,
      userId,
      mode: "edit",
      projectId,
      baseVersionId: baseVersionId === "-" ? null : baseVersionId,
      prompt,
      maxRepairs: 2,
      renderFinal: false,
    });
    console.log(
      JSON.stringify(
        {
          action: "ai-edit",
          projectId: result.projectId,
          versionId: result.versionId,
          agentRunId: result.agentRunId,
          inspections: result.inspections,
          repairs: result.repairs,
          diagnostics: result.diagnostics,
          report: result.report,
          notes: result.notes,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "manual-edit") {
    const [projectId, versionId, find, replace, label = "Manual edit"] = args;
    if (!projectId || !versionId || !find || replace === undefined)
      throw new Error("manual-edit <projectId> <versionId> <find> <replace> [label]");
    const found = await service.getStudioVersion(db, workspaceId, versionId);
    if (!found) throw new Error("Version not found.");
    const files = { ...found.version.files };
    let replaced = 0;
    for (const key of ["html", "css", "js"] as const) {
      if (files[key].includes(find)) {
        replaced += files[key].split(find).length - 1;
        files[key] = files[key].split(find).join(replace);
      }
    }
    if (replaced === 0) throw new Error(`Text "${find}" was not found in the selected version.`);
    const version = await service.createStudioVersion(db, {
      workspaceId,
      userId,
      projectId,
      parentVersionId: versionId,
      files,
      source: "manual",
      label,
      title: found.version.title,
      subtitle: found.version.subtitle,
      packages: found.version.packages,
      data: found.version.data,
      durationSeconds: found.version.duration_seconds,
      width: found.version.width,
      height: found.version.height,
      fps: found.version.fps,
      queuePreview: false,
    });
    const inspected = await service.inspectStudioVersion(db, {
      workspaceId,
      versionId: version.id,
      force: true,
      timeoutMs: 120000,
    });
    await db
      .from("browser_studio_projects")
      .update({ status: inspected.diagnostics.ok === true ? "ready" : "draft" })
      .eq("id", projectId)
      .eq("workspace_id", workspaceId);
    console.log(
      JSON.stringify(
        {
          action: "manual-edit",
          projectId,
          versionId: version.id,
          versionNumber: version.version_number,
          replaced,
          diagnostics: inspected.diagnostics,
          storagePath: inspected.storagePath,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "set-mode") {
    const [projectId, mode] = args;
    if (!projectId || (mode !== "ai" && mode !== "manual"))
      throw new Error("set-mode <projectId> <ai|manual>");
    await service.setStudioControlMode(db, { workspaceId, projectId, mode });
    console.log(JSON.stringify({ action: "set-mode", projectId, mode }));
    return;
  }

  if (command === "handoff") {
    const [projectId, versionId] = args;
    if (!projectId) throw new Error("handoff <projectId> [versionId]");
    const result = await handoff.handoffStudioProjectToProduction(db, {
      workspaceId,
      userId,
      projectId,
      versionId: versionId && versionId !== "-" ? versionId : null,
      budget: { maxCostUsd: 50, allowUnknownCosts: true },
      inspect: true,
    });
    console.log(JSON.stringify({ action: "handoff", ...result }, null, 2));
    return;
  }

  if (command === "status") {
    const runId = args[0];
    if (!runId) throw new Error("status <runId>");
    const detail = await prod.getProductionRunDetail(db, runId);
    if (!detail) throw new Error("Run not found.");
    console.log(
      JSON.stringify(
        {
          action: "status",
          runId,
          status: detail.run.status,
          currentStage: detail.run.currentStage,
          progress: detail.run.progress,
          error: detail.run.error,
          deliverables: detail.run.deliverables,
          budget: detail.run.budget,
          stages: detail.stages.map((stage) => ({
            key: stage.key,
            capability: stage.capability,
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

  if (command === "projects") {
    const projects = await service.listStudioProjects(db, workspaceId);
    console.log(JSON.stringify({ action: "projects", workspaceId, projects }, null, 2));
    return;
  }

  throw new Error(`Unknown command "${command}".`);
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
