"use client";

import type { ReviewResult } from "@imagineer/director";
import type { Composition } from "@imagineer/video-core";
import { Player } from "@imagineer/video-react/player";
import { CircleAlert, Info, ShieldCheck, TriangleAlert } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { approveAction, type DirectorActionState } from "../actions";
import { OpForm, type SessionRef } from "./op-form";

const ICON = { error: CircleAlert, warning: TriangleAlert, info: Info } as const;
const COLOR = { error: "text-danger", warning: "text-warning", info: "text-subtle" } as const;

export function ReviewSection({
  session,
  composition,
  review,
  canEdit,
  approved,
}: {
  session: SessionRef;
  composition: Composition | null;
  review: ReviewResult;
  canEdit: boolean;
  approved: boolean;
}) {
  const [state, action, pending] = useActionState<DirectorActionState, FormData>(approveAction, {});
  return (
    <div className="flex flex-col gap-4">
      {composition ? (
        <Player composition={composition} />
      ) : (
        <p className="text-sm text-danger">The storyboard does not compile yet.</p>
      )}
      <p className="text-xs text-subtle">
        Preview with music and estimated captions. Voices are generated after approval.{" "}
        {review.totalSeconds.toFixed(1)}s · {review.narrationWords} narrated words ·{" "}
        {review.speakers.length} speaker{review.speakers.length === 1 ? "" : "s"}.
      </p>
      {review.issues.length > 0 ? (
        <ul className="flex flex-col gap-1.5" aria-label="Review checklist">
          {review.issues.map((issue, i) => {
            const Icon = ICON[issue.level];
            return (
              <li key={i} className={`flex items-start gap-2 text-sm ${COLOR[issue.level]}`}>
                <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {issue.sceneId && <span className="font-mono text-xs">{issue.sceneId} · </span>}
                  {issue.message}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="flex items-center gap-2 text-sm text-success">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" /> No issues found.
        </p>
      )}
      {canEdit && review.issues.some((i) => /target/.test(i.message)) && (
        <OpForm session={session} op="fit_duration" label="Fit to target duration" />
      )}
      {canEdit && (
        <form action={action} className="flex flex-col gap-3 rounded-lg border border-border p-4">
          <input type="hidden" name="sessionId" value={session.sessionId} />
          <input type="hidden" name="versionId" value={session.versionId} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="confirm" className="mt-0.5 h-4 w-4 accent-orange-500" />
            I&apos;ve reviewed the storyboard and want to build this version as a composition.
          </label>
          <label className="flex items-start gap-2 text-sm text-muted">
            <input
              type="checkbox"
              name="generateNarration"
              defaultChecked
              className="mt-0.5 h-4 w-4 accent-orange-500"
            />
            Generate narration with the assigned voices now (may use provider credits)
          </label>
          <FormFeedback state={state} />
          <Button type="submit" disabled={pending || !review.canApprove} className="self-start">
            {pending
              ? "Building…"
              : approved
                ? "Approve again as a new composition"
                : "Approve & create composition"}
          </Button>
          <p className="text-xs text-subtle">
            Approval builds an editable composition. Rendering is a separate step you start from the
            composition.
          </p>
        </form>
      )}
    </div>
  );
}
