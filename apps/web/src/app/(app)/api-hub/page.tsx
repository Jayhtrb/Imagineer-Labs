import { budgetStatus, PROVIDER_LIST, type ProviderId } from "@imagineer/providers";
import { hasRoleAtLeast } from "@imagineer/shared";
import { Activity, CircleDollarSign, PlugZap, ShieldAlert, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { isCredentialEncryptionConfigured } from "@/lib/api-hub/crypto";
import {
  getSettings,
  getUsageSummary,
  listConnections,
  listModels,
  type ConnectionSummary,
} from "@/lib/api-hub/service";
import { formatCompact, formatRelativeTime, formatUsd, startOfMonthUtc } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { cn } from "@/lib/utils";
import { BudgetForm } from "./_components/budget-form";
import { ConnectButton, ConnectDialogProvider } from "./_components/connect-dialog";
import { ConnectionCard } from "./_components/connection-card";
import { ProviderTile } from "./_components/provider-tile";

export const metadata: Metadata = { title: "API Hub" };

const MODELS_PREVIEW = 60;

export default async function ApiHubPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;

  if (!workspace) {
    return (
      <>
        <PageHeader title="API Hub" description="Connect AI providers to your workspace." />
        <EmptyState
          icon={PlugZap}
          title="No workspace available"
          description="Sign in with Supabase configured to manage API connections."
        />
      </>
    );
  }

  const db = await createClient();
  const monthStart = startOfMonthUtc();
  const [connections, models, usage, settings] = await Promise.all([
    listConnections(db, workspace.id),
    listModels(db, workspace.id),
    getUsageSummary(db, workspace.id, monthStart),
    getSettings(db, workspace.id),
  ]);

  const encryptionReady = isCredentialEncryptionConfigured();
  const canManage = hasRoleAtLeast(workspace.role, "admin") && encryptionReady;
  const canUse = hasRoleAtLeast(workspace.role, "member") && encryptionReady;

  const modelsByConnection = new Map<string, string[]>();
  for (const model of models) {
    const list = modelsByConnection.get(model.credentialId) ?? [];
    if (list.length < MODELS_PREVIEW) list.push(model.modelId);
    modelsByConnection.set(model.credentialId, list);
  }

  const byProvider = new Map<ProviderId, ConnectionSummary[]>();
  for (const c of connections)
    byProvider.set(c.provider, [...(byProvider.get(c.provider) ?? []), c]);

  const healthy = connections.filter((c) => c.status === "healthy").length;
  const attention = connections.filter((c) => !["healthy", "untested"].includes(c.status)).length;
  const requests = usage.reduce((sum, row) => sum + row.requests, 0);
  const failures = usage.reduce((sum, row) => sum + row.failures, 0);
  const spend = usage.reduce((sum, row) => sum + row.costUsd, 0);
  const unpriced = usage.reduce((sum, row) => sum + row.unpricedRequests, 0);
  const budget = budgetStatus(spend, settings.monthlyBudgetUsd, settings.alertThresholdPct);
  const monthLabel = monthStart.toLocaleString("en-US", { month: "long", timeZone: "UTC" });

  return (
    <ConnectDialogProvider canManage={canManage}>
      <PageHeader
        title="API Hub"
        description="Connect AI providers once and use them across your workspace. Keys are encrypted server-side and never sent back to the browser."
        actions={<ConnectButton />}
      />

      {!encryptionReady && (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-lg border border-warning/30 bg-warning/10 p-4 text-sm text-warning"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>
            Credential encryption is not configured, so keys can’t be added or used. Set{" "}
            <code className="font-mono">CREDENTIALS_ENCRYPTION_KEYS</code> on the server — see{" "}
            <code className="font-mono">docs/API_HUB.md</code>.
          </p>
        </div>
      )}

      <section aria-label="Overview" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Connections"
          value={String(connections.length)}
          hint={`${byProvider.size} of ${PROVIDER_LIST.length} providers`}
        />
        <Stat
          label="Healthy"
          value={`${healthy}/${connections.length}`}
          hint={attention > 0 ? `${attention} need attention` : "All systems normal"}
          tone={attention > 0 ? "danger" : "success"}
        />
        <Stat
          label={`Requests · ${monthLabel}`}
          value={formatCompact(requests)}
          hint={failures > 0 ? `${failures} failed` : "No failures"}
        />
        <Stat
          label={`Est. spend · ${monthLabel}`}
          value={formatUsd(spend)}
          hint={
            budget.budgetUsd != null ? `of ${formatUsd(budget.budgetUsd)} budget` : "No budget set"
          }
          tone={
            budget.level === "exceeded"
              ? "danger"
              : budget.level === "warning"
                ? "warning"
                : undefined
          }
          progress={budget.ratio}
        />
      </section>

      <section aria-labelledby="providers-heading" className="mt-10">
        <SectionHeading
          id="providers-heading"
          title="Providers"
          description="Supported integrations. Add as many key profiles per provider as you need."
        />
        <ul className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
          {PROVIDER_LIST.map((provider) => {
            const list = byProvider.get(provider.id) ?? [];
            const worst = list.find((c) => !["healthy", "untested"].includes(c.status))?.status;
            return (
              <li key={provider.id}>
                <ProviderTile
                  provider={provider.id}
                  count={list.length}
                  status={
                    list.length === 0
                      ? null
                      : (worst ??
                        (list.some((c) => c.status === "healthy") ? "healthy" : "untested"))
                  }
                />
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="connections-heading" className="mt-10">
        <SectionHeading
          id="connections-heading"
          title="Connections"
          description="Key profiles for this workspace. Members can test connections; admins can add, replace and remove keys."
        />
        {connections.length === 0 ? (
          <EmptyState
            icon={PlugZap}
            title="No connections yet"
            description={
              canManage
                ? "Add your first provider key to start discovering models."
                : "A workspace admin can add provider keys here."
            }
            action={<ConnectButton label="Add your first connection" />}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {connections.map((connection) => (
              <ConnectionCard
                key={connection.id}
                connection={connection}
                models={modelsByConnection.get(connection.id) ?? []}
                canUse={canUse}
                canManage={canManage}
                lastTestedLabel={formatRelativeTime(connection.lastTestedAt)}
                rotatedLabel={formatRelativeTime(connection.keyRotatedAt)}
              />
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="usage-heading" className="mt-10 grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <SectionHeading
            id="usage-heading"
            title="Usage this month"
            description="Every provider call made through the hub is recorded per workspace."
          />
          <Card className="overflow-hidden">
            {usage.length === 0 ? (
              <p className="flex items-center gap-2 px-5 py-8 text-sm text-muted">
                <Activity className="h-4 w-4 text-subtle" aria-hidden="true" />
                No usage recorded yet this month.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-sm">
                  <thead className="border-b border-border text-xs text-subtle">
                    <tr>
                      <th scope="col" className="px-5 py-3 font-medium">
                        Provider / model
                      </th>
                      <th scope="col" className="px-3 py-3 text-right font-medium">
                        Requests
                      </th>
                      <th scope="col" className="px-3 py-3 text-right font-medium">
                        Volume
                      </th>
                      <th scope="col" className="px-5 py-3 text-right font-medium">
                        Est. cost
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {usage.map((row) => (
                      <tr key={`${row.provider}:${row.model ?? ""}:${row.unit}`}>
                        <td className="px-5 py-3">
                          <span className="font-medium text-foreground">
                            {PROVIDER_LIST.find((p) => p.id === row.provider)?.name}
                          </span>
                          <span className="block font-mono text-xs text-subtle">
                            {row.model ?? "connection checks"}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums">
                          {formatCompact(row.requests)}
                          {row.failures > 0 && (
                            <span className="block text-xs text-danger">{row.failures} failed</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right text-muted tabular-nums">
                          {row.unit === "characters"
                            ? `${formatCompact(row.inputTokens)} chars`
                            : `${formatCompact(row.inputTokens)} / ${formatCompact(row.outputTokens)} tokens`}
                        </td>
                        <td className="px-5 py-3 text-right tabular-nums">
                          {formatUsd(row.costUsd)}
                          {row.unpricedRequests > 0 && (
                            <span className="block text-xs text-subtle">
                              {row.unpricedRequests} unpriced
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          {unpriced > 0 && (
            <p className="mt-2 text-xs text-subtle">
              Costs are estimates from the pricing table; requests for models without a price are
              shown as unpriced.
            </p>
          )}
        </div>

        <div className="min-w-0">
          <SectionHeading title="Cost controls" description="Monthly budget for estimated spend." />
          <Card className="p-5">
            <div className="mb-4 flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-orange-500/10 text-orange-600">
                <CircleDollarSign className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <p className="text-sm font-medium">
                  {budget.budgetUsd != null
                    ? `${formatUsd(spend)} of ${formatUsd(budget.budgetUsd)}`
                    : "No monthly budget"}
                </p>
                <p className="text-xs text-subtle">
                  {budget.level === "exceeded"
                    ? "Budget exceeded"
                    : budget.level === "warning"
                      ? `Above ${settings.alertThresholdPct}% alert threshold`
                      : "Resets on the 1st (UTC)"}
                </p>
              </div>
            </div>
            {hasRoleAtLeast(workspace.role, "admin") ? (
              <BudgetForm
                monthlyBudgetUsd={settings.monthlyBudgetUsd}
                alertThresholdPct={settings.alertThresholdPct}
              />
            ) : (
              <p className="text-xs text-subtle">Only admins can change the budget.</p>
            )}
          </Card>
          <p className="mt-3 flex items-start gap-2 text-xs text-subtle">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
            Keys are encrypted with AES-256-GCM, bound to this workspace, and only decrypted on the
            server for outbound provider calls.
          </p>
        </div>
      </section>
    </ConnectDialogProvider>
  );
}

function SectionHeading({
  id,
  title,
  description,
}: {
  id?: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="mb-4">
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
  progress,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "success" | "warning" | "danger";
  progress?: number | null;
}) {
  return (
    <Card className="p-4 sm:p-5">
      <p className="truncate text-xs font-medium text-subtle">{label}</p>
      <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p
        className={cn(
          "mt-1 truncate text-xs",
          tone === "success" && "text-success",
          tone === "warning" && "text-warning",
          tone === "danger" && "text-danger",
          !tone && "text-muted",
        )}
      >
        {hint}
      </p>
      {progress != null && (
        <div
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-graphite-200"
          role="meter"
          aria-label="Budget used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(Math.min(progress, 1) * 100)}
        >
          <div
            className={cn(
              "h-full rounded-full",
              tone === "danger"
                ? "bg-danger"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-brand-gradient",
            )}
            style={{ width: `${Math.min(progress, 1) * 100}%` }}
          />
        </div>
      )}
    </Card>
  );
}
