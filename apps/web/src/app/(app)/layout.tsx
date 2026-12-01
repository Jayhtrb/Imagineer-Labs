import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { getViewerContext } from "@/lib/tenant";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewerContext();

  // Defence in depth: the proxy already redirects unauthenticated requests.
  if (viewer.configured && !viewer.user) redirect("/login");
  if (!viewer.configured && process.env.NODE_ENV === "production") {
    redirect("/login?error=not-configured");
  }

  return <AppShell viewer={viewer}>{children}</AppShell>;
}
