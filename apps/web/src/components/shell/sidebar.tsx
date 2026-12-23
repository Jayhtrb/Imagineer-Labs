import Link from "next/link";
import { Sparkles } from "lucide-react";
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
    <div className="flex h-full flex-col gap-5 px-4 py-5">
      <Link
        href="/dashboard"
        onClick={onNavigate}
        className="px-1"
        aria-label="Imagineer Labs home"
      >
        <Logo />
      </Link>
      <WorkspaceBadge workspace={workspace} />
      <div className="flex-1 overflow-y-auto">
        <SidebarNav onNavigate={onNavigate} />
      </div>
      <div className="rounded-[22px] p-4 neo-dark">
        <p className="flex items-center gap-2 text-xs font-bold tracking-[0.08em] text-orange-300 uppercase">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          Video engine
        </p>
        <p className="mt-1.5 text-xs leading-relaxed text-[#c9cde0]">
          Idea → storyboard → composition with the AI Director. Rendering stays code-driven.
        </p>
      </div>
    </div>
  );
}

export function Sidebar({ workspace }: { workspace: ViewerWorkspace | null }) {
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-sidebar border-r border-white/70 bg-[linear-gradient(180deg,rgba(250,250,253,0.96),rgba(235,237,243,0.94))] shadow-[14px_0_40px_-20px_rgba(120,125,145,0.5)] backdrop-blur-xl lg:block">
      <SidebarContent workspace={workspace} />
    </aside>
  );
}
