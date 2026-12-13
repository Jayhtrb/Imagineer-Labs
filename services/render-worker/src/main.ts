import { createClient } from "@supabase/supabase-js";
import { runAnalyzer } from "./analyzer";
import { runConnectors } from "./connectors";
import { loadConfig } from "./config";
import { runWorker } from "./worker";

const config = loadConfig();
const db = createClient(config.supabaseUrl, config.serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const log = (event: string, fields: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log("worker.stopping", { signal });
    controller.abort();
  });
}

await Promise.all([
  runWorker(db, config, log, controller.signal),
  config.probeReferences ? runAnalyzer(db, config, log, controller.signal) : Promise.resolve(),
  config.connectors ? runConnectors(db, config, log, controller.signal) : Promise.resolve(),
]);
