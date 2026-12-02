import { Badge } from "@/components/ui/badge";
import { formatRelativeTime } from "@/lib/format";
import type { ReviewSummary } from "@/lib/skills/service";
import { PLATFORM_LABELS, VIRALITY_TARGET_LABELS } from "@/lib/skills/schemas";
import { ScoreCard } from "./score-card";

function contentText(content: Record<string, unknown>): string {
  const text = content["text"];
  if (typeof text === "string") return text;
  return JSON.stringify(content, null, 2);
}

function Bullets({
  title,
  items,
  tone,
}: {
  title: string;
  items: string[];
  tone: "success" | "warning" | "neutral";
}) {
  if (items.length === 0) return null;
  const dot =
    tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-subtle";
  return (
    <div>
      <h4 className="text-xs font-semibold tracking-wide text-subtle uppercase">{title}</h4>
      <ul className="mt-1.5 space-y-1">
        {items.map((item, i) => (
          <li key={i} className="flex items-start gap-2 text-sm text-foreground">
            <span
              className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`}
              aria-hidden="true"
            />
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ReviewDetail({ review }: { review: ReviewSummary }) {
  if (review.status === "queued") {
    return <p className="text-sm text-muted">This review is still being scored…</p>;
  }
  if (review.status === "failed") {
    return (
      <p className="text-sm text-danger">
        Review failed{review.error ? `: ${review.error}` : "."} Try running it again.
      </p>
    );
  }

  const feedback = review.feedback;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="orange">{VIRALITY_TARGET_LABELS[review.targetType]}</Badge>
        {review.platform && <Badge>{PLATFORM_LABELS[review.platform]}</Badge>}
        {review.model && <Badge tone="neutral">{review.model}</Badge>}
      </div>

      <div>
        <h4 className="mb-1.5 text-xs font-semibold tracking-wide text-subtle uppercase">
          Reviewed content
        </h4>
        <p className="rounded-md border border-border bg-surface-raised/40 px-3 py-2 text-sm whitespace-pre-wrap text-foreground">
          {contentText(review.content)}
        </p>
      </div>

      {review.scores && <ScoreCard scores={review.scores} />}

      {feedback && (
        <div className="space-y-4">
          <p className="text-base font-semibold text-foreground">{feedback.headline}</p>
          <Bullets title="Strengths" items={feedback.strengths} tone="success" />
          <Bullets title="Weaknesses" items={feedback.weaknesses} tone="warning" />
          <Bullets title="Suggestions" items={feedback.suggestions} tone="neutral" />
          {feedback.improvedVersion && (
            <div>
              <h4 className="text-xs font-semibold tracking-wide text-subtle uppercase">
                Improved version
              </h4>
              <p className="mt-1.5 rounded-md border border-border bg-surface-raised/40 px-3 py-2 text-sm whitespace-pre-wrap text-foreground">
                {feedback.improvedVersion}
              </p>
            </div>
          )}
        </div>
      )}

      <p className="text-xs text-subtle">
        Submitted {formatRelativeTime(review.createdAt).toLowerCase()}
      </p>
    </div>
  );
}
