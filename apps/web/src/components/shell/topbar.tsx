import { LogOut } from "lucide-react";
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
    <header className="sticky top-0 z-20 flex h-topbar items-center gap-3 border-b border-border bg-background/80 px-4 backdrop-blur sm:px-6">
      <MobileNav workspace={viewer.activeWorkspace} />
      <LogoMark className="h-7 w-7 lg:hidden" />
      <div className="flex-1" />
      {viewer.user ? (
        <div className="flex items-center gap-3">
          <div className="hidden text-right sm:block">
            <p className="text-sm font-medium text-foreground">{viewer.user.name}</p>
            {viewer.user.email && <p className="text-xs text-subtle">{viewer.user.email}</p>}
          </div>
          <span
            aria-hidden="true"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-gradient text-xs font-bold text-graphite-950"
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
