import type { Metadata } from "next";
import { ROLE_LABELS } from "@imagineer/shared";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  describeLimit,
  LIMIT_KEYS,
  PLAN_LABELS,
  PLAN_LIMITS,
  type PlanTier,
} from "@/lib/usage/plans";
import { getUsageCounts, getWorkspacePlan, type UsageCounts } from "@/lib/usage/service";
import { bakuStatus, cliAnythingStatus, hermesStatus } from "@imagineer/agent-tools";
import { SettingsForms } from "./_components/settings-forms";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const viewer = await getViewerContext();
  const ws = viewer.activeWorkspace;

  const rows: [string, string][] = [
    ["Workspace", ws?.name ?? "—"],
    ["Slug", ws?.slug ?? "—"],
    ["Your role", ws ? ROLE_LABELS[ws.role] : "—"],
    ["Account", viewer.user?.email ?? "—"],
  ];

  const [hermes, cliAnything, baku] = await Promise.all([
    hermesStatus(),
    cliAnythingStatus("blender"),
    bakuStatus(),
  ]);
  const flag = (name: string) => ["1", "true"].includes((process.env[name] ?? "").toLowerCase());
  const hermesConfigured = flag("IMAGINEER_HERMES_ENABLED") || flag("HERMES_ENABLED");
  const cliConfigured = flag("IMAGINEER_CLI_ANYTHING_ENABLED") || flag("CLI_ANYTHING_ENABLED");
  const bakuConfigured = flag("IMAGINEER_BAKU_ENABLED") || flag("BAKU_ENABLED");
  const integrations = [
    {
      name: "Hermes Agent",
      kind: "Agent runtime",
      available: hermes.available || hermesConfigured,
      detail: hermes.available
        ? `${hermes.version ?? "installed"} — ${hermes.binaryPath ?? ""}`
        : hermesConfigured
          ? "Worker-configured (IMAGINEER_HERMES_ENABLED on the web app); not detected on this app server."
          : hermes.reason,
      license: "MIT",
      env: "IMAGINEER_HERMES_BIN, IMAGINEER_HERMES_TIMEOUT_MS, IMAGINEER_HERMES_TOOLSETS",
    },
    {
      name: "CLI-Anything (Blender harness)",
      kind: "Application automation bridge",
      available: cliAnything.available || cliConfigured,
      detail: cliAnything.available
        ? `${cliAnything.binaryPath ?? ""} → ${cliAnything.appPath ?? ""}${cliAnything.appVersion ? ` (${cliAnything.appVersion})` : ""}`
        : cliConfigured
          ? "Worker-configured (IMAGINEER_CLI_ANYTHING_ENABLED on the web app); not detected on this app server."
          : cliAnything.reason,
      license: "Apache-2.0 repo / harness setup.py declares MIT (verify); Blender GPL",
      env: "IMAGINEER_CLI_ANYTHING_BLENDER_BIN, IMAGINEER_BLENDER_BIN",
    },
    {
      name: "Baku",
      kind: "Blender 3D rendering engine",
      available: baku.available,
      detail: baku.available ? (baku.version ?? "installed") : baku.reason,
      license: "GPL-3.0-or-later (external process; not vendored)",
      env: "IMAGINEER_BAKU_BIN, IMAGINEER_BAKU_GPU, BAKU_RUNTIME_DIR",
    },
  ];
  const configured = [
    ["CREDENTIALS_ENCRYPTION_KEYS", Boolean(process.env.CREDENTIALS_ENCRYPTION_KEYS)],
    ["BATCH1_BRIDGE_COMMAND", Boolean(process.env.BATCH1_BRIDGE_COMMAND)],
    ["BATCH1_BRIDGE_SCRIPT", Boolean(process.env.BATCH1_BRIDGE_SCRIPT)],
    ["IMAGINEER_AGENT_WORKSPACE_ROOT", Boolean(process.env.IMAGINEER_AGENT_WORKSPACE_ROOT)],
    ["IMAGINEER_HERMES_MOCK", Boolean(process.env.IMAGINEER_HERMES_MOCK)],
    ["IMAGINEER_HERMES_ENABLED", hermesConfigured],
    ["IMAGINEER_CLI_ANYTHING_ENABLED", cliConfigured],
    ["IMAGINEER_BAKU_ENABLED", bakuConfigured],
  ] as const;

  let plan: PlanTier = "free";
  let usage: UsageCounts = { projects: 0, rendersThisMonth: 0, aiThisMonth: 0 };
  if (ws) {
    const db = await createClient();
    [plan, usage] = await Promise.all([getWorkspacePlan(db, ws.id), getUsageCounts(db, ws.id)]);
  }

  return (
    <>
      <PageHeader title="Settings" description="Workspace and account configuration." />

      <Card>
        <CardHeader>
          <CardTitle>Workspace</CardTitle>
          <CardDescription>Details for your active workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="divide-y divide-border">
            {rows.map(([label, value]) => (
              <div key={label} className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-3">
                <dt className="text-sm text-subtle">{label}</dt>
                <dd className="truncate text-sm text-foreground sm:col-span-2">{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Batch 1 worker runtimes</CardTitle>
          <CardDescription>
            Status on this app server. Hermes, CLI-Anything and Baku execute on the trusted worker
            host (not in the browser or Vercel); worker env, provider credentials and production
            budgets remain server-side. Existing workspace budgets and API Hub limits apply to
            agent/tool runs.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-3">
            {integrations.map((item) => (
              <div key={item.name} className="rounded-2xl border border-border p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold text-foreground">{item.name}</p>
                  <Badge tone={item.available ? "success" : "neutral"}>
                    {item.available ? "Available" : "Unavailable"}
                  </Badge>
                </div>
                <p className="mt-1 text-xs font-semibold text-orange-700">{item.kind}</p>
                <p className="mt-2 text-xs break-words text-muted">
                  {item.detail || "Not detected."}
                </p>
                <p className="mt-2 text-[11px] text-subtle">Licence: {item.license}</p>
                <p className="mt-1 font-mono text-[11px] text-subtle">{item.env}</p>
              </div>
            ))}
          </div>
          <div className="rounded-2xl border border-border p-4">
            <p className="text-sm font-semibold text-foreground">Configuration (worker env)</p>
            <dl className="mt-2 grid gap-2 sm:grid-cols-2">
              {configured.map(([key, isSet]) => (
                <div key={key} className="flex items-center justify-between gap-3 text-xs">
                  <dt className="font-mono text-muted">{key}</dt>
                  <dd className="text-subtle">{isSet ? "set" : "not set"}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-subtle">
              Limits: IMAGINEER_HERMES_TIMEOUT_MS, IMAGINEER_AGENT_WORKSPACE_ROOT,
              IMAGINEER_HERMES_TOOLSETS, IMAGINEER_BAKU_GPU, RENDER_CONNECTORS /
              RENDER_CONNECTOR_TIMEOUT_MS / RENDER_CONNECTOR_MAX_OUTPUT_BYTES. Baku GPU slots
              default to gpu_slots=2 / max_gpu_sessions=3 in the Baku runtime.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Plan &amp; usage</CardTitle>
          <CardDescription>Your current plan and what you&apos;ve used this month.</CardDescription>
        </CardHeader>
        <CardContent>
          <Badge tone={plan === "free" ? "neutral" : plan === "pro" ? "purple" : "orange"}>
            {PLAN_LABELS[plan]}
          </Badge>
          <dl className="mt-4 divide-y divide-border">
            {LIMIT_KEYS.map((key) => {
              const limit = PLAN_LIMITS[plan][key];
              const used =
                key === "maxProjects"
                  ? usage.projects
                  : key === "maxRendersPerMonth"
                    ? usage.rendersThisMonth
                    : usage.aiThisMonth;
              return (
                <div key={key} className="flex items-center justify-between py-3">
                  <dt className="text-sm text-subtle">{describeLimit(key)}</dt>
                  <dd className="text-sm text-foreground">
                    {limit === -1 ? `${used} used` : `${used} of ${limit}`}
                  </dd>
                </div>
              );
            })}
          </dl>
        </CardContent>
      </Card>

      <div className="mt-6 flex flex-col gap-6">
        <SettingsForms workspaceName={ws?.name ?? ""} profileName={viewer.user?.name ?? ""} />
      </div>
    </>
  );
}
