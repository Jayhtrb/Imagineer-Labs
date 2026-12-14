import Link from "next/link";
import { ArrowRight, ShieldCheck, Sparkles, Users } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { Logo } from "@/components/ui/logo";

const pillars = [
  {
    icon: Users,
    title: "Built for teams",
    body: "Workspaces, roles and shared projects from day one.",
  },
  {
    icon: ShieldCheck,
    title: "Secure by default",
    body: "Tenant isolation enforced in the database with row-level security.",
  },
  {
    icon: Sparkles,
    title: "Ready to scale",
    body: "A modular foundation for API services and rendering workers.",
  },
];

export default function HomePage() {
  return (
    <div className="flex min-h-dvh flex-col bg-app-glow">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-5 sm:px-6">
        <Logo />
        <nav className="flex items-center gap-2">
          <Link href="/login" className={buttonClassName({ variant: "ghost" })}>
            Sign in
          </Link>
          <Link href="/signup" className={buttonClassName({ variant: "primary" })}>
            Get started
          </Link>
        </nav>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-4 py-16 sm:px-6">
        <p className="text-sm font-medium tracking-wide text-orange-600">Imagineer Labs</p>
        <h1 className="mt-4 max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
          Where your team&apos;s <span className="text-brand-gradient">ideas become stories</span>.
        </h1>
        <p className="mt-6 max-w-xl text-lg text-muted">
          One workspace to plan, organise and produce creative projects together.
        </p>
        <div className="mt-10 flex flex-wrap gap-3">
          <Link href="/signup" className={buttonClassName({ size: "lg" })}>
            Create your workspace <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
          <Link href="/dashboard" className={buttonClassName({ variant: "secondary", size: "lg" })}>
            Open dashboard
          </Link>
        </div>

        <ul className="mt-20 grid gap-4 sm:grid-cols-3">
          {pillars.map(({ icon: Icon, title, body }) => (
            <li key={title} className="rounded-lg border border-border bg-surface/70 p-5">
              <Icon className="h-5 w-5 text-orange-600" aria-hidden="true" />
              <h2 className="mt-3 font-semibold">{title}</h2>
              <p className="mt-1 text-sm text-muted">{body}</p>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
