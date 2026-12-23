/**
 * Persistent production worker (P2 Autonomous Production Runtime).
 *
 * Polls active production runs, advances each in a bounded batch through the
 * P0 orchestrator (per-run lock, stale-stage/lock recovery, retries, budget
 * preflight, capability invocation adapter, provider fallbacks, re-plan) and
 * writes a heartbeat for the UI. Browser tabs are never needed to advance a
 * production.
 *
 * Local usage (from apps/web):
 *   NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/production-worker.ts
 *
 * Required env: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL),
 * SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_ANON_KEY,
 * PRODUCTION_WORKER_EMAIL and PRODUCTION_WORKER_PASSWORD (a workspace
 * member/admin/owner service account), plus the app encryption keys for API Hub
 * calls. For local development only, missing env values are read from
 * <repo>/.secrets when NODE_ENV is not production (or
 * PRODUCTION_WORKER_LOAD_LOCAL_ENV=1). The worker never falls back to a personal
 * login file implicitly. See worker-runtime.ts for the PRODUCTION_WORKER_* tuning
 * variables.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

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

// Local developer convenience only: never read repo secret files in production.
if (process.env.NODE_ENV !== "production" || process.env.PRODUCTION_WORKER_LOAD_LOCAL_ENV === "1") {
  loadEnvFile(path.join(ROOT, ".secrets/supabase.env"));
  loadEnvFile(path.join(ROOT, ".secrets/app.env"));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const {
    advanceProductionRunAsWorker,
    listActiveProductionRunIds,
    parseProductionWorkerConfig,
    recoverFailedProductionRun,
    replanFailedProductionRun,
    writeProductionWorkerHeartbeat,
  } = await import("@/lib/production/worker-runtime");
  const { ProductionWorker } = await import("@imagineer/production");

  const config = parseProductionWorkerConfig();
  const adminDb = createClient(config.supabaseUrl, config.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Capabilities run under a real workspace-member session: the app's
  // permission boundary (RLS + SECURITY DEFINER RPC role checks) relies on
  // auth.uid(). The service-role client is only used for queue listing,
  // heartbeat and worker bookkeeping.
  if (!config.workerEmail || !config.workerPassword) {
    throw new Error(
      "PRODUCTION_WORKER_EMAIL and PRODUCTION_WORKER_PASSWORD are required (a workspace member service account).",
    );
  }
  const runDb = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error: authError } = await runDb.auth.signInWithPassword({
    email: config.workerEmail,
    password: config.workerPassword,
  });
  if (authError || !auth.user) {
    throw new Error(`Production worker sign-in failed: ${authError?.message ?? "no user"}`);
  }
  const workerUserId = auth.user.id;
  const { data: memberships, error: memberError } = await adminDb
    .from("workspace_members")
    .select("workspace_id, role")
    .eq("user_id", workerUserId);
  if (memberError) {
    throw new Error(`Could not load worker workspace memberships: ${memberError.message}`);
  }
  // A production worker executes runs only in workspaces where its service
  // account holds an execution role (member/admin/owner); viewers are read-only.
  const workspaceIds = (memberships ?? [])
    .filter((row) => ["member", "admin", "owner"].includes(row.role))
    .map((row) => row.workspace_id);
  if (workspaceIds.length === 0) {
    throw new Error(
      "The production worker user is not a member/admin/owner of any workspace; a viewer account cannot execute productions.",
    );
  }
  const db = runDb;
  const log = (event: string, fields: Record<string, unknown> = {}): void => {
    console.log(
      JSON.stringify({
        time: new Date().toISOString(),
        workerId: config.workerId,
        event,
        ...fields,
      }),
    );
  };

  const controller = new AbortController();
  let stopping = false;
  let finished = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      if (stopping) return;
      stopping = true;
      log("worker.stopping", { signal });
      controller.abort();
    });
  }

  let stats = { processed: 0, failed: 0, skipped: 0, errors: 0 };
  const holder: { worker?: InstanceType<typeof ProductionWorker> } = {};
  const beat = async (stopped = false): Promise<void> => {
    try {
      await writeProductionWorkerHeartbeat(adminDb, {
        workerId: config.workerId,
        concurrency: config.concurrency,
        maxSteps: config.maxSteps,
        activeRuns: holder.worker?.activeRunIds ?? [],
        processedRuns: stats.processed,
        version: "p2-autonomous-runtime-1",
        stopped,
      });
    } catch (error) {
      log("worker.heartbeat_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const staleBeforeIso = () => new Date(Date.now() - config.lockTtlMs).toISOString();
  const worker = new ProductionWorker({
    workerId: config.workerId,
    concurrency: config.concurrency,
    pollIntervalMs: config.pollIntervalMs,
    maxSteps: config.maxSteps,
    signal: controller.signal,
    listRunIds: (limit) =>
      listActiveProductionRunIds(adminDb, {
        limit,
        staleBeforeIso: staleBeforeIso(),
        workspaceIds,
      }),
    advance: async (runId, ownerId) => {
      try {
        const result = await advanceProductionRunAsWorker(db, runId, {
          workerId: ownerId,
          lockTtlMs: config.lockTtlMs,
          staleStageMs: config.staleStageMs,
          maxSteps: config.maxSteps,
          capabilityTimeoutMs: config.capabilityTimeoutMs,
        });
        if (result.status !== "locked" && result.status !== "missing") {
          log("run.advanced", {
            runId,
            status: result.status,
            executed: result.executed,
            waiting: result.waiting,
            failed: result.failed,
            progress: result.progress,
          });
        }
        return result;
      } catch (error) {
        log("run.advance_failed", {
          runId,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
    onFailedRun: async (runId, result) => {
      log("run.failed", { runId, failed: result.failed });
      if (!config.autoReplan) return;
      // Wave 1.4: targeted technique fallback first (preserves successful
      // stages); blueprint-level re-plan remains the fallback of last resort.
      const recovery = await recoverFailedProductionRun(db, runId);
      if (recovery.recovered) {
        log("run.recovered", {
          runId,
          stageKey: recovery.stageKey,
          reason: recovery.reason,
          fallbacks: recovery.fallbacks,
        });
        return;
      }
      log("run.recovery_skipped", { runId, reason: recovery.reason });
      const outcome = await replanFailedProductionRun(db, runId);
      log(outcome.replanned ? "run.replanned" : "run.replan_skipped", {
        runId,
        recoveryReason: recovery.reason,
        ...outcome,
      });
    },
    onCycle: async (info) => {
      stats = {
        processed: info.processed,
        failed: info.failed,
        skipped: info.skipped,
        errors: info.errors,
      };
      await beat(false);
    },
    onError: (error, info) => {
      log("worker.error", {
        phase: info.phase,
        runId: info.runId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });

  holder.worker = worker;

  await beat(false);
  const heartbeat = setInterval(() => {
    void beat(false);
  }, config.heartbeatMs);
  heartbeat.unref?.();
  log("worker.started", {
    concurrency: config.concurrency,
    maxSteps: config.maxSteps,
    pollIntervalMs: config.pollIntervalMs,
    lockTtlMs: config.lockTtlMs,
    staleStageMs: config.staleStageMs,
    capabilityTimeoutMs: config.capabilityTimeoutMs,
    autoReplan: config.autoReplan,
    userId: workerUserId,
    workspaces: workspaceIds.length,
  });

  const runPromise = worker.run().finally(() => {
    finished = true;
  });
  runPromise.catch((error: unknown) => {
    log("worker.crashed", { error: error instanceof Error ? error.message : String(error) });
  });

  if (!controller.signal.aborted) {
    await new Promise<void>((resolve) => {
      controller.signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }
  await Promise.race([runPromise.catch(() => {}), sleep(config.shutdownGraceMs)]);
  const forced = !finished;
  clearInterval(heartbeat);
  await beat(true);
  log("worker.stopped", { forced, activeRuns: worker.activeRunIds });
  if (forced) process.exit(1);
}

main().catch((error) => {
  console.error(
    JSON.stringify({
      time: new Date().toISOString(),
      event: "worker.fatal",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exit(1);
});
