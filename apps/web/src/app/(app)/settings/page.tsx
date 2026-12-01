import type { Metadata } from "next";
import { ROLE_LABELS } from "@imagineer/shared";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getViewerContext } from "@/lib/tenant";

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
    </>
  );
}
