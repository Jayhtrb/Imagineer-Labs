"use client";

import { Eye, Loader2, Sparkles, Trash2 } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import {
  analyzeVisionAction,
  deleteReferenceVideoAction,
  runAnalysisAction,
  type AnalyzerActionState,
} from "../actions";

export function AnalyzeButton({ videoId, enabled }: { videoId: string; enabled: boolean }) {
  const [state, action, pending] = useActionState<AnalyzerActionState, FormData>(
    runAnalysisAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="videoId" value={videoId} />
      <Button type="submit" variant="primary" disabled={!enabled || pending}>
        {pending ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Sparkles className="h-4 w-4" aria-hidden="true" />
        )}
        {pending ? "Analyzing…" : state.ok ? "Analyze again" : "Analyze"}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

export function DeleteButton({ videoId }: { videoId: string }) {
  const [state, action, pending] = useActionState<AnalyzerActionState, FormData>(
    deleteReferenceVideoAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="videoId" value={videoId} />
      <Button type="submit" variant="danger" disabled={pending}>
        <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

export function VisionButton({ videoId, enabled }: { videoId: string; enabled: boolean }) {
  const [state, action, pending] = useActionState<AnalyzerActionState, FormData>(
    analyzeVisionAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="videoId" value={videoId} />
      <Button type="submit" variant="secondary" disabled={!enabled || pending}>
        {pending ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Eye className="h-4 w-4" aria-hidden="true" />
        )}
        {pending ? "Analyzing frames…" : state.ok ? "Analyze frames again" : "Analyze frames"}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}
