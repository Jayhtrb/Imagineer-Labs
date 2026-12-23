import type { ReactNode } from "react";
import type { ViewerContext } from "@/lib/tenant";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";

export function AppShell({ viewer, children }: { viewer: ViewerContext; children: ReactNode }) {
  return (
    <div className="relative z-10 min-h-dvh bg-app-glow">
      <a
        href="#main"
        className="sr-only z-50 rounded-full bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <Sidebar workspace={viewer.activeWorkspace} />
      <div className="flex min-h-dvh flex-col lg:pl-sidebar">
        <Topbar viewer={viewer} />
        {!viewer.configured && (
          <div
            role="status"
            className="border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-warning sm:px-6"
          >
            Supabase is not configured — authentication is disabled in this development preview. See{" "}
            <code className="font-mono">docs/SETUP.md</code>.
          </div>
        )}
        <main
          id="main"
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
