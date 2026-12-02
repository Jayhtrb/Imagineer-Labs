import type { Metadata } from "next";
import Link from "next/link";
import { Clapperboard, FolderKanban, Images, Users } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonClassName } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { getUsageCounts } from "@/lib/usage/service";
import { Onboarding } from "./_components/onboarding";

export const metadata: Metadata = { title: "Dashboard" };

const quickLinks = [
  {
    href: "/projects",
    label: "Projects",
    description: "Plan and organise work.",
    icon: FolderKanban,
  },
  { href: "/assets", label: "Assets", description: "Your shared media library.", icon: Images },
  { href: "/team", label: "Team", description: "Invite collaborators.", icon: Users },
];

export default async function DashboardPage() {
  const viewer = await getViewerContext();
  const firstName = viewer.user?.name.split(" ")[0];
  const ws = viewer.activeWorkspace;

  let projects = 0;
  let renders = 0;
  let hasProvider = false;
  if (ws) {
    const db = await createClient();
    const usage = await getUsageCounts(db, ws.id);
    const { count } = await db
      .from("api_credentials")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ws.id);
    projects = usage.projects;
    renders = usage.rendersThisMonth;
    hasProvider = (count ?? 0) > 0;
  }

  return (
    <>
      <PageHeader
        title={firstName ? `Welcome back, ${firstName}` : "Dashboard"}
        description={
          viewer.activeWorkspace
            ? `You're working in ${viewer.activeWorkspace.name}.`
            : "Your studio overview."
        }
        actions={
          <Link href="/projects" className={buttonClassName()}>
            View projects
          </Link>
        }
      />

      {projects === 0 ? (
        <Onboarding hasProvider={hasProvider} hasProject={false} hasRender={renders > 0} />
      ) : (
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Continue where you left off</CardTitle>
            <CardDescription>
              You have {projects} {projects === 1 ? "project" : "projects"} and {renders}{" "}
              {renders === 1 ? "render" : "renders"} this month.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-3">
            <Link
              href="/projects"
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              Open projects
            </Link>
            <Link href="/director" className={buttonClassName({ variant: "ghost", size: "sm" })}>
              Continue in the AI Director
            </Link>
          </CardContent>
        </Card>
      )}

      <section
        aria-labelledby="quick-links"
        className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
      >
        <h2 id="quick-links" className="sr-only">
          Quick links
        </h2>
        {quickLinks.map(({ href, label, description, icon: Icon }) => (
          <Link key={href} href={href} className="group rounded-lg focus-visible:outline-offset-4">
            <Card className="h-full transition-colors group-hover:border-border-strong">
              <CardHeader>
                <Icon className="mb-2 h-5 w-5 text-orange-400" aria-hidden="true" />
                <CardTitle>{label}</CardTitle>
                <CardDescription>{description}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
        ))}
      </section>

      <Card className="mt-6 overflow-hidden">
        <div className="h-1 bg-brand-gradient" aria-hidden="true" />
        <CardHeader>
          <div className="flex items-center gap-2">
            <Clapperboard className="h-5 w-5 text-purple-300" aria-hidden="true" />
            <CardTitle>Programmatic video engine</CardTitle>
            <Badge tone="purple">New</Badge>
          </div>
          <CardDescription>
            Build scene-based compositions as code, preview them live and render MP4s on workers.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Link href="/projects" className={buttonClassName({ variant: "secondary", size: "sm" })}>
            Open projects
          </Link>
          <Link href="/director" className={buttonClassName({ variant: "ghost", size: "sm" })}>
            Start with the AI Director
          </Link>
        </CardContent>
      </Card>
    </>
  );
}
