"use client";

import { Eye, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Modal } from "@/components/ui/modal";
import { formatRelativeTime } from "@/lib/format";
import type { ReviewSummary } from "@/lib/skills/service";
import { PLATFORM_LABELS, VIRALITY_TARGET_LABELS } from "@/lib/skills/schemas";
import { deleteReviewAction, type ReviewActionState } from "../actions";
import { ReviewDetail } from "./review-detail";

const STATUS_TONE = { queued: "neutral", completed: "success", failed: "warning" } as const;

function DeleteReviewButton({ id }: { id: string }) {
  const [, action, pending] = useActionState<ReviewActionState, FormData>(deleteReviewAction, {});
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <Button
        type="submit"
        variant="danger"
        size="sm"
        disabled={pending}
        aria-label="Delete review"
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
    </form>
  );
}

function ReviewRow({ review, canDelete }: { review: ReviewSummary; canDelete: boolean }) {
  const [open, setOpen] = useState(false);
  const headline = review.feedback?.headline ?? null;

  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {review.scores && (
                <span className="rounded-md bg-orange-500/10 px-2 py-0.5 text-sm font-bold text-orange-300 tabular-nums">
                  {review.scores.overall}
                </span>
              )}
              <Badge tone={STATUS_TONE[review.status]}>{review.status}</Badge>
              <Badge tone="orange">{VIRALITY_TARGET_LABELS[review.targetType]}</Badge>
              {review.platform && <Badge>{PLATFORM_LABELS[review.platform]}</Badge>}
            </div>
            <p className="mt-2 line-clamp-2 text-sm text-foreground">
              {headline ?? (review.status === "failed" ? "Review failed" : "Scoring…")}
            </p>
            <p className="mt-1 text-xs text-subtle">
              {formatRelativeTime(review.createdAt).toLowerCase()}
              {review.model ? ` · ${review.model}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              View
            </Button>
            {canDelete && <DeleteReviewButton id={review.id} />}
          </div>
        </div>
      </CardContent>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Virality review"
        className="max-w-xl"
      >
        {open && <ReviewDetail review={review} />}
      </Modal>
    </Card>
  );
}

export function ReviewList({
  reviews,
  canDelete,
}: {
  reviews: ReviewSummary[];
  canDelete: boolean;
}) {
  return (
    <ul className="space-y-3">
      {reviews.map((review) => (
        <li key={review.id}>
          <ReviewRow review={review} canDelete={canDelete} />
        </li>
      ))}
    </ul>
  );
}
