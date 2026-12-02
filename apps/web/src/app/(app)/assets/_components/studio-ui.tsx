"use client";

import type { VisualAssetState } from "@imagineer/images";
import { Check, ImageOff, Loader2, X } from "lucide-react";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button, type ButtonVariant } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import type { StudioCandidate, StudioImage } from "@/lib/visual-assets/studio";
import { cn } from "@/lib/utils";
import { reviewAction, type StudioActionState } from "../actions";

/** Model picker option: value is "provider|model|connectionId". */
export interface ModelChoice {
  value: string;
  label: string;
  live: boolean;
  maxCandidates: number;
}

export const STATUS_LABEL: Record<VisualAssetState, string> = {
  proposed: "Proposed",
  generating: "Generating",
  generated: "Needs review",
  failed: "Failed",
  approved: "Approved",
  rejected: "Rejected",
  attached: "In use",
  archived: "Archived",
};

const STATUS_TONE: Record<
  VisualAssetState,
  "neutral" | "orange" | "purple" | "success" | "warning"
> = {
  proposed: "neutral",
  generating: "orange",
  generated: "purple",
  failed: "warning",
  approved: "success",
  rejected: "warning",
  attached: "success",
  archived: "neutral",
};

export function StatusBadge({ status }: { status: VisualAssetState }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

export const formatBytes = (n: number) =>
  n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

/**
 * A signed-URL image. Signed URLs expire, so a failed load refreshes the
 * page data once to get fresh ones.
 */
export function AssetImage({
  image,
  alt,
  className,
  fit = "cover",
}: {
  image: Pick<StudioImage, "url" | "width" | "height"> | null;
  alt: string;
  className?: string;
  fit?: "cover" | "contain";
}) {
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  if (!image?.url || failed)
    return (
      <div
        className={cn("flex items-center justify-center bg-graphite-900 text-subtle", className)}
      >
        <ImageOff className="h-5 w-5" aria-hidden="true" />
        <span className="sr-only">{alt}</span>
      </div>
    );
  return (
    // Signed Storage URLs are private and short-lived, so next/image's optimizer can't cache them.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={image.url}
      alt={alt}
      width={image.width}
      height={image.height}
      loading="lazy"
      className={cn(
        "bg-graphite-900",
        fit === "cover" ? "object-cover" : "object-contain",
        className,
      )}
      onError={() => {
        setFailed(true);
        router.refresh();
      }}
    />
  );
}

export function ModelSelect({
  models,
  name = "model",
  id,
  defaultValue,
  className,
}: {
  models: ModelChoice[];
  name?: string;
  id?: string;
  defaultValue?: string;
  className?: string;
}) {
  const first = models.find((m) => m.live)?.value ?? "";
  return (
    <Select id={id} name={name} defaultValue={defaultValue ?? first} className={className} required>
      {models.length === 0 && <option value="">No image models — connect OpenAI or Gemini</option>}
      {models.map((m) => (
        <option key={m.value} value={m.value} disabled={!m.live}>
          {m.label}
          {m.live ? "" : " (disabled on this server)"}
        </option>
      ))}
    </Select>
  );
}

/** A server-action form with inline feedback; refreshes nothing itself (actions revalidate). */
export function ActionForm({
  action,
  children,
  className,
  onDone,
  feedback = true,
}: {
  action: (prev: StudioActionState, formData: FormData) => Promise<StudioActionState>;
  children: (pending: boolean) => ReactNode;
  className?: string;
  onDone?: () => void;
  feedback?: boolean;
}) {
  const [state, run, pending] = useActionState<StudioActionState, FormData>(action, {});
  useEffect(() => {
    if (state.ok) onDone?.();
  }, [state, onDone]);
  return (
    <form action={run} className={className}>
      {children(pending)}
      {feedback && state.nonce ? <FormFeedback state={state} className="mt-2" /> : null}
    </form>
  );
}

export function SubmitButton({
  pending,
  children,
  variant = "secondary",
  size = "sm",
  disabled,
  className,
  name,
  value,
  ariaLabel,
}: {
  pending: boolean;
  children: ReactNode;
  variant?: ButtonVariant;
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
  name?: string;
  value?: string;
  ariaLabel?: string;
}) {
  return (
    <Button
      type="submit"
      variant={variant}
      size={size}
      disabled={pending || disabled}
      className={className}
      name={name}
      value={value}
      aria-label={ariaLabel}
    >
      {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
      {children}
    </Button>
  );
}

/** Approve / reject / archive, as fits the candidate's state. */
export function ReviewButtons({
  candidate,
  compact = false,
}: {
  candidate: Pick<StudioCandidate, "id" | "status">;
  compact?: boolean;
}) {
  const s = candidate.status;
  const canApprove = s === "generated" || s === "rejected";
  const canReject = s === "generated" || s === "approved";
  const canArchive = ["proposed", "failed", "generated", "approved", "rejected"].includes(s);
  if (!canApprove && !canReject && !canArchive) return null;
  return (
    <ActionForm action={reviewAction} className="flex flex-wrap items-center gap-1.5">
      {(pending) => (
        <>
          <input type="hidden" name="id" value={candidate.id} />
          {canApprove && (
            <SubmitButton pending={pending} variant="primary" name="decision" value="approve">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              {compact ? "Approve" : s === "rejected" ? "Approve after all" : "Approve"}
            </SubmitButton>
          )}
          {canReject && (
            <SubmitButton pending={pending} name="decision" value="reject">
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Reject
            </SubmitButton>
          )}
          {canArchive && !compact && (
            <SubmitButton pending={pending} variant="ghost" name="decision" value="archive">
              Archive
            </SubmitButton>
          )}
        </>
      )}
    </ActionForm>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-subtle">{label}</dt>
      <dd className="mt-0.5 text-sm break-words text-foreground">{children}</dd>
    </div>
  );
}

/** Full-size preview with prompt, settings, provenance and lifecycle history. */
export function CandidateViewer({
  candidate,
  sceneTitle,
  onClose,
  canEdit,
}: {
  candidate: StudioCandidate | null;
  sceneTitle?: string;
  onClose: () => void;
  canEdit: boolean;
}) {
  return (
    <Modal
      open={!!candidate}
      onClose={onClose}
      title={candidate ? `Candidate ${candidate.index + 1}` : ""}
      description={sceneTitle ? `Scene: ${sceneTitle}` : "Custom prompt"}
      className="max-w-5xl"
    >
      {candidate && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-h-48 items-center justify-center rounded-lg border border-border bg-graphite-950">
            {candidate.image ? (
              <AssetImage
                image={candidate.image}
                alt={candidate.prompt}
                fit="contain"
                className="max-h-[65vh] w-full rounded-lg"
              />
            ) : (
              <p className="p-6 text-sm text-subtle">
                {candidate.status === "failed"
                  ? `No image: ${candidate.error ?? "generation failed"}`
                  : "No image yet."}
              </p>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={candidate.status} />
              {candidate.reviewNote && (
                <span className="text-xs text-muted">“{candidate.reviewNote}”</span>
              )}
            </div>
            {canEdit && <ReviewButtons candidate={candidate} />}
            <dl className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <Field label="Prompt">{candidate.prompt}</Field>
              </div>
              {candidate.proposedPrompt && candidate.proposedPrompt !== candidate.prompt && (
                <div className="col-span-2">
                  <Field label="AI-proposed prompt (before your edit)">
                    <span className="text-muted">{candidate.proposedPrompt}</span>
                  </Field>
                </div>
              )}
              {candidate.negativePrompt && (
                <div className="col-span-2">
                  <Field label="Avoid">{candidate.negativePrompt}</Field>
                </div>
              )}
              {candidate.provenance.revisedPrompt && (
                <div className="col-span-2">
                  <Field label="Provider's revised prompt">
                    {candidate.provenance.revisedPrompt}
                  </Field>
                </div>
              )}
              <Field label="Provider">{candidate.provider ?? "—"}</Field>
              <Field label="Model">{candidate.model ?? "—"}</Field>
              <Field label="Aspect · quality">
                {candidate.aspectRatio} · {candidate.quality}
              </Field>
              {candidate.image && (
                <Field label="File">
                  {candidate.image.width}×{candidate.image.height} ·{" "}
                  {candidate.image.mimeType.replace("image/", "").toUpperCase()} ·{" "}
                  {formatBytes(candidate.image.byteSize)}
                </Field>
              )}
              {candidate.provenance.requestId && (
                <div className="col-span-2">
                  <Field label="Provider request id">
                    <code className="text-xs">{candidate.provenance.requestId}</code>
                  </Field>
                </div>
              )}
              {candidate.image && (
                <div className="col-span-2">
                  <Field label="SHA-256 (verified in storage)">
                    <code className="text-xs break-all text-muted">{candidate.image.sha256}</code>
                  </Field>
                </div>
              )}
              {!!candidate.provenance.warnings?.length && (
                <div className="col-span-2">
                  <Field label="Notes">{candidate.provenance.warnings.join(" ")}</Field>
                </div>
              )}
            </dl>
            <div>
              <h3 className="mb-1.5 text-xs font-medium text-subtle">History</h3>
              <ol className="flex flex-col gap-1 border-l border-border pl-3 text-xs">
                {candidate.history.map((e, i) => (
                  <li key={i}>
                    <span className="text-foreground">{STATUS_LABEL[e.to]}</span>
                    {e.note && <span className="text-muted"> — {e.note}</span>}
                    <span className="block text-subtle">{new Date(e.at).toLocaleString()}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Side-by-side comparison of 2–4 candidates, with review actions under each. */
export function CompareView({
  candidates,
  onClose,
  canEdit,
}: {
  candidates: StudioCandidate[];
  onClose: () => void;
  canEdit: boolean;
}) {
  return (
    <Modal
      open={candidates.length > 1}
      onClose={onClose}
      title="Compare candidates"
      description="Same scale, side by side. Approve the one to use."
      className="max-w-6xl"
    >
      <div
        className={cn(
          "grid gap-4",
          candidates.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-2 xl:grid-cols-4",
        )}
      >
        {candidates.map((c) => (
          <figure key={c.id} className="flex min-w-0 flex-col gap-2">
            <AssetImage
              image={c.image}
              alt={c.prompt}
              fit="contain"
              className="aspect-video w-full rounded-lg border border-border"
            />
            <figcaption className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 text-xs">
                <StatusBadge status={c.status} />
                <span className="truncate text-muted">
                  #{c.index + 1} · {c.model}
                </span>
              </div>
              {canEdit && <ReviewButtons candidate={c} compact />}
            </figcaption>
          </figure>
        ))}
      </div>
    </Modal>
  );
}
