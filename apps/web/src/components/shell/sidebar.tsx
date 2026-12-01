import Link from "next/link";
import { Logo } from "@/components/ui/logo";
import type { ViewerWorkspace } from "@/lib/tenant";
import { SidebarNav } from "./sidebar-nav";
import { WorkspaceBadge } from "./workspace-badge";

export function SidebarContent({
  workspace,
  onNavigate,
}: {
  workspace: ViewerWorkspace | null;
  onNavigate?: () => void;
}) {
  return (
    <div className="flex h-full flex-col gap-6 px-3 py-4">
      <Link
        href="/dashboard"
        onClick={onNavigate}
        className="px-2"
        aria-label="Imagineer Labs home"
      >
        <Logo />
      </Link>
      <WorkspaceBadge workspace={workspace} />
      <div className="flex-1 overflow-y-auto">
        <SidebarNav onNavigate={onNavigate} />
      </div>
      <div className="rounded-lg border border-orange-500/20 bg-orange-500/5 p-3">
        <p className="text-xs font-medium text-orange-200">Video engine</p>
        <p className="mt-1 text-xs text-muted">
          Idea → storyboard → composition with the AI Director. Rendering stays code-driven.
        </p>
      </div>
    </div>
  );
}

export function Sidebar({ workspace }: { workspace: ViewerWorkspace | null }) {
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-sidebar border-r border-border bg-surface/80 backdrop-blur lg:block">
      <SidebarContent workspace={workspace} />
    </aside>
  );
}
