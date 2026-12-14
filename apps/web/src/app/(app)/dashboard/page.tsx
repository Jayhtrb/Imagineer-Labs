import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowUpRight,
  Clapperboard,
  FolderKanban,
  Images,
  Plug,
  Sparkles,
  Users,
} from "lucide-react";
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
    href: "/quick-reel",
    label: "Quick Reel",
    description: "Idea to narrated, rendered reel.",
    icon: Sparkles,
  },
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
  let providers = 0;
  if (ws) {
    const db = await createClient();
    const usage = await getUsageCounts(db, ws.id);
    const { count } = await db
      .from("api_credentials")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ws.id);
    projects = usage.projects;
    renders = usage.rendersThisMonth;
    providers = count ?? 0;
  }
  const hasProvider = providers > 0;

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
          <>
            <Link href="/quick-reel" className={buttonClassName({ size: "sm" })}>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              New reel
            </Link>
            <Link
              href="/projects"
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              View projects
            </Link>
          </>
        }
      />

      {projects === 0 ? (
        <Onboarding hasProvider={hasProvider} hasProject={false} hasRender={renders > 0} />
      ) : (
        <>
          <section aria-label="Workspace stats" className="grid gap-4 sm:grid-cols-3">
            <Card className="border-white/10 neo-dark">
              <CardHeader className="flex-row items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold tracking-[0.16em] text-orange-300 uppercase">
                    Projects
                  </p>
                  <p className="mt-3 text-[44px] leading-none font-extrabold tracking-[-0.04em] text-white">
                    {projects}
                  </p>
                </div>
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-white/15">
                  <FolderKanban className="h-5 w-5" aria-hidden="true" />
                </span>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-[#c9cde0]">Active works in your studio.</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex-row items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                    Renders this month
                  </p>
                  <p className="mt-3 text-[44px] leading-none font-extrabold tracking-[-0.04em] text-foreground">
                    {renders}
                  </p>
                </div>
                <span className="flex h-11 w-11 items-center justify-center rounded-full text-orange-600 neo-raised">
                  <Clapperboard className="h-5 w-5" aria-hidden="true" />
                </span>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted">MP4s encoded by the render workers.</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex-row items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                    Connected providers
                  </p>
                  <p className="mt-3 text-[44px] leading-none font-extrabold tracking-[-0.04em] text-foreground">
                    {providers}
                  </p>
                </div>
                <span className="flex h-11 w-11 items-center justify-center rounded-full text-orange-600 neo-raised">
                  <Plug className="h-5 w-5" aria-hidden="true" />
                </span>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted">Image, voice and chat connections.</p>
              </CardContent>
            </Card>
          </section>

          <section aria-labelledby="quick-links" className="mt-8">
            <h2
              id="quick-links"
              className="mb-4 text-sm font-bold tracking-[0.12em] text-subtle uppercase"
            >
              Jump back in
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {quickLinks.map(({ href, label, description, icon: Icon }) => (
                <Link
                  key={href}
                  href={href}
                  className="group rounded-[24px] focus-visible:outline-offset-4"
                >
                  <Card className="h-full transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-[18px_18px_38px_rgba(160,165,180,0.42),-14px_-14px_30px_rgba(255,255,255,0.92)]">
                    <CardHeader>
                      <div className="mb-2 flex items-center justify-between">
                        <span className="flex h-11 w-11 items-center justify-center rounded-full text-orange-600 neo-raised">
                          <Icon className="h-5 w-5" aria-hidden="true" />
                        </span>
                        <ArrowUpRight
                          className="h-4 w-4 text-subtle transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-orange-600"
                          aria-hidden="true"
                        />
                      </div>
                      <CardTitle>{label}</CardTitle>
                      <CardDescription>{description}</CardDescription>
                    </CardHeader>
                  </Card>
                </Link>
              ))}
            </div>
          </section>

          <section className="mt-8 grid gap-4 lg:grid-cols-2">
            <Card className="relative overflow-hidden border-white/10 neo-dark">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-24 -right-16 h-64 w-64 rounded-full bg-orange-500/25 blur-3xl"
              />
              <CardHeader>
                <div className="flex items-center gap-2">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-orange-300 ring-1 ring-white/15">
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <CardTitle className="text-white">Quick Reel Studio</CardTitle>
                  <span className="rounded-full border border-orange-300/30 bg-orange-300/10 px-2.5 py-0.5 text-xs font-semibold text-orange-200">
                    Automated
                  </span>
                </div>
                <p className="text-sm text-[#c9cde0]">
                  One idea → hooks, storyboard, voiceover, scene visuals and a rendered MP4. Use AI
                  images or an MCP connector tool.
                </p>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-3">
                <Link href="/quick-reel" className={buttonClassName({ size: "sm" })}>
                  Start a reel
                </Link>
                <Link
                  href="/connectors"
                  className={buttonClassName({
                    variant: "secondary",
                    size: "sm",
                    className:
                      "border-white/15 bg-white/10 text-white shadow-none hover:text-orange-200",
                  })}
                >
                  Connect tools
                </Link>
              </CardContent>
            </Card>

            <Card>
              <div className="h-1 rounded-t-[24px] bg-brand-gradient" aria-hidden="true" />
              <CardHeader>
                <div className="flex items-center gap-2">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full text-orange-600 neo-raised">
                    <Clapperboard className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <CardTitle>Programmatic video engine</CardTitle>
                  <Badge tone="purple">New</Badge>
                </div>
                <CardDescription>
                  Build scene-based compositions as code, preview them live and render MP4s on
                  workers.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-3">
                <Link
                  href="/projects"
                  className={buttonClassName({ variant: "secondary", size: "sm" })}
                >
                  Open projects
                </Link>
                <Link
                  href="/director"
                  className={buttonClassName({ variant: "ghost", size: "sm" })}
                >
                  Start with the AI Director
                </Link>
              </CardContent>
            </Card>
          </section>
        </>
      )}
    </>
  );
}
