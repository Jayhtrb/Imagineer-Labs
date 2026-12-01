import { ROLE_LABELS } from "@imagineer/shared";
import type { ViewerWorkspace } from "@/lib/tenant";

export function WorkspaceBadge({ workspace }: { workspace: ViewerWorkspace | null }) {
  const initial = workspace?.name.charAt(0).toUpperCase() ?? "?";

  return (
    <div className="flex items-center gap-3 rounded-md border border-border bg-surface-raised px-3 py-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-purple-500/15 text-sm font-semibold text-purple-300">
        {initial}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">
          {workspace?.name ?? "No workspace"}
        </span>
        <span className="block truncate text-xs text-subtle">
          {workspace ? ROLE_LABELS[workspace.role] : "Connect Supabase to begin"}
        </span>
      </span>
    </div>
  );
}
