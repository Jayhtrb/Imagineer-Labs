import { ROLE_LABELS } from "@imagineer/shared";
import type { ViewerWorkspace } from "@/lib/tenant";

export function WorkspaceBadge({ workspace }: { workspace: ViewerWorkspace | null }) {
  const initial = workspace?.name.charAt(0).toUpperCase() ?? "?";

  return (
    <div className="flex items-center gap-3 rounded-[18px] border border-white/75 bg-[linear-gradient(145deg,#fbfbfd,#e9ebf1)] px-3 py-2.5 shadow-[6px_6px_14px_rgba(160,165,180,0.35),-6px_-6px_14px_rgba(255,255,255,0.9)]">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[linear-gradient(140deg,#262a52,#101226)] text-sm font-bold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]">
        {initial}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold text-foreground">
          {workspace?.name ?? "No workspace"}
        </span>
        <span className="block truncate text-xs text-subtle">
          {workspace ? ROLE_LABELS[workspace.role] : "Connect Supabase to begin"}
        </span>
      </span>
    </div>
  );
}
