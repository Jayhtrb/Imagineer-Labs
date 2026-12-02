"use client";

import { Eye, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Modal } from "@/components/ui/modal";
import type { SkillSummary } from "@/lib/skills/service";
import { PLATFORM_LABELS, SKILL_KIND_LABELS } from "@/lib/skills/schemas";
import { deleteSkillAction, type SkillActionState } from "../actions";
import { SkillDetail } from "./skill-detail";
import { EditSkillButton } from "./skill-form";

function DeleteSkillButton({ id }: { id: string }) {
  const [, action, pending] = useActionState<SkillActionState, FormData>(deleteSkillAction, {});
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="danger" size="sm" disabled={pending} aria-label="Delete skill">
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        Delete
      </Button>
    </form>
  );
}

export function SkillCard({
  skill,
  canEdit,
  canDelete,
}: {
  skill: SkillSummary;
  canEdit: boolean;
  canDelete: boolean;
}) {
  const [open, setOpen] = useState(false);
  const isBuiltin = skill.workspaceId === null;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <CardTitle className="truncate">{skill.name}</CardTitle>
          {isBuiltin && <Badge tone="purple">Built-in</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <Badge tone="orange">{SKILL_KIND_LABELS[skill.kind]}</Badge>
          {skill.platform && <Badge>{PLATFORM_LABELS[skill.platform]}</Badge>}
          {skill.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="text-xs text-subtle">
              #{tag}
            </span>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        <p className="line-clamp-2 text-sm text-muted">{skill.description ?? "No description."}</p>
        <div className="mt-4 flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            View
          </Button>
          {!isBuiltin && canEdit && <EditSkillButton skill={skill} />}
          {!isBuiltin && canDelete && <DeleteSkillButton id={skill.id} />}
        </div>
      </CardContent>
      <Modal open={open} onClose={() => setOpen(false)} title="Skill detail" className="max-w-xl">
        {open && <SkillDetail skill={skill} />}
      </Modal>
    </Card>
  );
}
