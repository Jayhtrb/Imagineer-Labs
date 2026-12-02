"use client";

import { CircleCheck, CircleX, LayoutTemplate, Lightbulb, Sparkles } from "lucide-react";
import { useActionState } from "react";
import type { Guidance } from "@imagineer/analyzer";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormFeedback } from "@/components/ui/form-feedback";
import { useInDirectorAction, type AnalyzerActionState } from "../actions";

function List({
  icon: Icon,
  items,
  tone = "text-muted",
}: {
  icon: typeof Lightbulb;
  items: string[];
  tone?: string;
}) {
  if (!items.length) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((item, i) => (
        <li key={i} className={`flex items-start gap-2 text-sm ${tone}`}>
          <Icon className="mt-0.5 h-4 w-4 shrink-0 text-subtle" aria-hidden="true" />
          {item}
        </li>
      ))}
    </ul>
  );
}

export function GuidancePanel({ videoId, guidance }: { videoId: string; guidance: Guidance }) {
  const [state, action, pending] = useActionState<AnalyzerActionState, FormData>(
    useInDirectorAction,
    {},
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Production guidance</CardTitle>
        <CardDescription>
          Actionable takeaways — seed a new AI Director session from them.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div>
          <h4 className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
            <Lightbulb className="h-4 w-4 text-subtle" aria-hidden="true" /> Recommendations
          </h4>
          <List icon={Lightbulb} items={guidance.recommendations} />
        </div>

        {guidance.templates.length > 0 && (
          <div>
            <h4 className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
              <LayoutTemplate className="h-4 w-4 text-subtle" aria-hidden="true" /> Reusable
              templates
            </h4>
            <ul className="flex flex-col gap-2">
              {guidance.templates.map((t, i) => (
                <li key={i} className="text-sm text-muted">
                  <span className="font-medium text-foreground">{t.name}</span> — {t.description}
                </li>
              ))}
            </ul>
          </div>
        )}

        {guidance.dos.length > 0 && (
          <div>
            <h4 className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
              <CircleCheck className="h-4 w-4 text-success" aria-hidden="true" /> Do
            </h4>
            <List icon={CircleCheck} items={guidance.dos} />
          </div>
        )}

        {guidance.donts.length > 0 && (
          <div>
            <h4 className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
              <CircleX className="h-4 w-4 text-danger" aria-hidden="true" /> Don&apos;t
            </h4>
            <List icon={CircleX} items={guidance.donts} />
          </div>
        )}

        <form action={action} className="flex flex-col gap-2 border-t border-border pt-4">
          <input type="hidden" name="videoId" value={videoId} />
          <Button type="submit" variant="primary" disabled={pending} className="self-start">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            {pending ? "Opening…" : "Use in Director"}
          </Button>
          <FormFeedback state={state} />
        </form>
      </CardContent>
    </Card>
  );
}
