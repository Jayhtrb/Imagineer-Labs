"use client";

import { PLATFORM_PRESETS, type Brief } from "@imagineer/director";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { BriefFields } from "./new-session";
import { OpForm, type SessionRef } from "./op-form";

export function BriefCard({
  session,
  brief,
  format,
  canEdit,
}: {
  session: SessionRef;
  brief: Brief;
  format: string;
  canEdit: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-foreground">{brief.idea}</p>
      <p className="text-xs text-subtle">
        {PLATFORM_PRESETS[brief.platform].name} · {format} · {brief.durationSeconds}s target ·{" "}
        {brief.tone} · for {brief.audience} · {brief.language}
        {brief.callToAction ? ` · CTA “${brief.callToAction}”` : ""}
      </p>
      {canEdit && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setOpen(true)}>
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Change brief or format
        </Button>
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Brief & format"
        description="Change the platform, aspect ratio or duration at any point. A new version is saved."
        className="max-w-2xl"
      >
        {open && (
          <OpForm
            session={session}
            op="update_brief"
            label="Save brief"
            variant="primary"
            size="md"
            onDone={() => setOpen(false)}
          >
            <BriefFields defaults={{ ...brief, aspect: brief.aspect ?? "" }} />
            <label className="flex items-center gap-2 text-sm text-muted">
              <input
                type="checkbox"
                name="refit"
                defaultChecked
                className="h-4 w-4 accent-orange-500"
              />
              Rescale scene durations to the new target
            </label>
          </OpForm>
        )}
      </Modal>
    </div>
  );
}
