import Link from "next/link";
import { LogOut, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LogoMark } from "@/components/ui/logo";
import type { ViewerContext } from "@/lib/tenant";
import { MobileNav } from "./mobile-nav";

export function Topbar({ viewer }: { viewer: ViewerContext }) {
  const initials = (viewer.user?.name ?? "Guest")
    .split(/\s+/)
    .map((part) => part.charAt(0))
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <header className="sticky top-0 z-20 flex h-topbar items-center gap-3 border-b border-white/70 bg-[#eef0f4]/80 px-4 shadow-[0_18px_30px_-26px_rgba(120,125,145,0.55)] backdrop-blur-xl sm:px-6">
      <MobileNav workspace={viewer.activeWorkspace} />
      <LogoMark className="h-8 w-8 lg:hidden" />
      <div className="flex-1" />
      <Link
        href="/quick-reel"
        className="inline-flex items-center gap-2 rounded-full bg-[linear-gradient(135deg,#ff9a3d_0%,#ff5a36_46%,#ff2f45_100%)] px-4 py-2 text-sm font-semibold text-white shadow-[0_10px_20px_-10px_rgba(255,70,60,0.65),inset_0_1px_0_rgba(255,255,255,0.35)] transition-all hover:brightness-[1.06]"
      >
        <Sparkles className="h-4 w-4" aria-hidden="true" />
        <span className="hidden sm:inline">New reel</span>
      </Link>
      {viewer.user ? (
        <div className="flex items-center gap-2.5 sm:gap-3">
          <div className="hidden text-right sm:block">
            <p className="text-sm font-bold text-foreground">{viewer.user.name}</p>
            {viewer.user.email && <p className="text-xs text-subtle">{viewer.user.email}</p>}
          </div>
          <span
            aria-hidden="true"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[linear-gradient(140deg,#262a52,#101226)] text-xs font-bold text-white shadow-[6px_6px_14px_rgba(160,165,180,0.45),-6px_-6px_14px_rgba(255,255,255,0.9)] ring-2 ring-white/70"
          >
            {initials}
          </span>
          <form action="/auth/signout" method="post">
            <Button type="submit" variant="ghost" size="icon" aria-label="Sign out">
              <LogOut className="h-4 w-4" aria-hidden="true" />
            </Button>
          </form>
        </div>
      ) : (
        <span className="text-sm text-subtle">Not signed in</span>
      )}
    </header>
  );
}
