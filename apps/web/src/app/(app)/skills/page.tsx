import { hasRoleAtLeast } from "@imagineer/shared";
import type { SkillKind } from "@imagineer/skills";
import { BookOpen, Library } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { listSkills } from "@/lib/skills/service";
import { SKILL_KIND_LABELS, SKILL_KIND_OPTIONS } from "@/lib/skills/schemas";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { SkillCard } from "./_components/skill-card";
import { NewSkillButton } from "./_components/skill-form";

export const metadata: Metadata = { title: "Skill Library" };

const VALID_KINDS = new Set<string>(SKILL_KIND_OPTIONS);

export default async function SkillsPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string }>;
}) {
  const { kind } = await searchParams;
  const activeKind: SkillKind | null = kind && VALID_KINDS.has(kind) ? (kind as SkillKind) : null;

  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) {
    return (
      <>
        <PageHeader
          title="Skill Library"
          description="Reusable hooks, templates, frameworks and techniques."
        />
        <EmptyState
          icon={Library}
          title="No workspace available"
          description="Sign in with Supabase configured to use the Skill Library."
        />
      </>
    );
  }

  const skills = await listSkills(await createClient(), workspace.id);
  const filtered = activeKind ? skills.filter((s) => s.kind === activeKind) : skills;
  const builtin = filtered.filter((s) => s.workspaceId === null);
  const own = filtered.filter((s) => s.workspaceId !== null);

  const canEdit = hasRoleAtLeast(workspace.role, "member");
  const canDelete = hasRoleAtLeast(workspace.role, "admin");

  return (
    <>
      <PageHeader
        title="Skill Library"
        description="Reusable hooks, templates, frameworks and techniques. Built-in skills are shared read-only; workspace skills are yours to edit."
        actions={canEdit ? <NewSkillButton /> : undefined}
      />

      <nav className="mb-6 flex flex-wrap gap-2" aria-label="Filter by kind">
        <Link
          href="/skills"
          className={`rounded-full border px-3 py-1 text-sm transition-colors ${
            activeKind === null
              ? "border-orange-500/40 bg-orange-500/10 text-orange-300"
              : "border-border text-muted hover:bg-surface-raised hover:text-foreground"
          }`}
        >
          All
        </Link>
        {SKILL_KIND_OPTIONS.map((k) => (
          <Link
            key={k}
            href={`/skills?kind=${k}`}
            className={`rounded-full border px-3 py-1 text-sm transition-colors ${
              activeKind === k
                ? "border-orange-500/40 bg-orange-500/10 text-orange-300"
                : "border-border text-muted hover:bg-surface-raised hover:text-foreground"
            }`}
          >
            {SKILL_KIND_LABELS[k]}
          </Link>
        ))}
      </nav>

      {filtered.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title={
            activeKind
              ? `No ${SKILL_KIND_LABELS[activeKind].toLowerCase()} skills`
              : "No skills yet"
          }
          description={
            canEdit
              ? "Create your first workspace skill, or pick another kind to browse."
              : "There are no skills here yet."
          }
        />
      ) : (
        <div className="space-y-8">
          {builtin.length > 0 && (
            <section aria-label="Built-in skills">
              <div className="mb-3 flex items-center gap-2">
                <h2 className="text-sm font-semibold text-foreground">Built-in</h2>
                <Badge tone="purple">{builtin.length}</Badge>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {builtin.map((s) => (
                  <SkillCard key={s.id} skill={s} canEdit={false} canDelete={false} />
                ))}
              </div>
            </section>
          )}
          {own.length > 0 && (
            <section aria-label="Workspace skills">
              <div className="mb-3 flex items-center gap-2">
                <h2 className="text-sm font-semibold text-foreground">Workspace</h2>
                <Badge>{own.length}</Badge>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {own.map((s) => (
                  <SkillCard key={s.id} skill={s} canEdit={canEdit} canDelete={canDelete} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </>
  );
}
