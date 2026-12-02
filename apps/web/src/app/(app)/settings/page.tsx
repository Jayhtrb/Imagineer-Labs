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
