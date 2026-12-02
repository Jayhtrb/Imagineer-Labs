"use client";

import { Sparkles } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Label } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  PLATFORM_LABELS,
  PLATFORM_OPTIONS,
  VIRALITY_TARGET_LABELS,
  VIRALITY_TARGET_OPTIONS,
} from "@/lib/skills/schemas";
import { runReviewAction, type ReviewActionState } from "../actions";
import { ReviewDetail } from "./review-detail";

export function ReviewForm({ canEdit }: { canEdit: boolean }) {
  const [state, action, pending] = useActionState<ReviewActionState, FormData>(runReviewAction, {});

  return (
    <Card>
      <CardHeader>
        <CardTitle>Score a hook, script or storyboard</CardTitle>
        <CardDescription>
          A model scores virality across five dimensions and suggests fixes. Generation runs only
          when you press the button.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <fieldset disabled={!canEdit || pending} className="flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="review-target">Target type</Label>
                <Select id="review-target" name="targetType" defaultValue="hook">
                  {VIRALITY_TARGET_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {VIRALITY_TARGET_LABELS[t]}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="review-platform">Platform</Label>
                <Select id="review-platform" name="platform" defaultValue="">
                  <option value="">Any platform</option>
                  {PLATFORM_OPTIONS.map((p) => (
                    <option key={p} value={p}>
                      {PLATFORM_LABELS[p]}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="review-content">Hook / script / storyboard</Label>
              <textarea
                id="review-content"
                name="content"
                required
                rows={8}
                maxLength={50_000}
                placeholder="Paste the hook, script or storyboard you want scored…"
                className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground placeholder:text-subtle focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <Button type="submit" disabled={!canEdit || pending}>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {pending ? "Scoring…" : "Run review"}
              </Button>
              {!canEdit && (
                <p className="text-xs text-subtle">Viewers can read reviews but not run them.</p>
              )}
            </div>
          </fieldset>
          <FormFeedback state={state} />
        </form>

        {state.review && (
          <div className="mt-6 border-t border-border pt-6">
            <ReviewDetail review={state.review} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
