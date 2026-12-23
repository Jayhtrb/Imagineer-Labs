"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import type { ViewerWorkspace } from "@/lib/tenant";
import { cn } from "@/lib/utils";
import { SidebarContent } from "./sidebar";

const noopSubscribe = () => () => {};

/** True only on the client, without a hydration mismatch. */
function useIsClient() {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

export function MobileNav({ workspace }: { workspace: ViewerWorkspace | null }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const isClient = useIsClient();

  // Close the drawer on route change.
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <div className="lg:hidden">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Open navigation"
        aria-expanded={open}
        aria-controls="mobile-nav"
        onClick={() => setOpen(true)}
      >
        <Menu className="h-5 w-5" aria-hidden="true" />
      </Button>

      {isClient &&
        createPortal(
          <>
            <div
              className={cn(
                "fixed inset-0 z-40 bg-[#151731]/40 backdrop-blur-sm transition-opacity",
                open ? "opacity-100" : "pointer-events-none opacity-0",
              )}
              onClick={() => setOpen(false)}
              aria-hidden="true"
            />
            <div
              id="mobile-nav"
              role="dialog"
              aria-modal="true"
              aria-label="Navigation"
              inert={!open}
              className={cn(
                "fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] border-r border-white/70 bg-[linear-gradient(180deg,#fafafd,#ebedf3)] shadow-[14px_0_40px_-20px_rgba(120,125,145,0.5)] transition-transform duration-200 ease-out-quart",
                open ? "translate-x-0" : "-translate-x-full",
              )}
            >
              <Button
                variant="ghost"
                size="icon"
                aria-label="Close navigation"
                className="absolute top-3 right-2"
                onClick={() => setOpen(false)}
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </Button>
              <SidebarContent workspace={workspace} onNavigate={() => setOpen(false)} />
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}
