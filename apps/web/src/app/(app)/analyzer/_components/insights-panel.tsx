import { Layers, MessageSquareQuote, Repeat2, Sparkles, TrendingUp } from "lucide-react";
import type { ReactNode } from "react";
import type { Insights } from "@imagineer/analyzer";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDuration } from "./video-card";

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Sparkles;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h4 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
        <Icon className="h-4 w-4 text-subtle" aria-hidden="true" /> {title}
      </h4>
      {children}
    </section>
  );
}

export function InsightsPanel({ insights }: { insights: Insights }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Insights</CardTitle>
        <CardDescription>The model&apos;s reading of what makes this video work.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <Section icon={Sparkles} title="Hooks">
          <ul className="flex flex-col gap-2">
            {insights.hooks.map((hook, i) => (
              <li key={i} className="text-sm text-muted">
                <span className="font-medium text-foreground">{hook.type}</span>
                {hook.timestamp != null ? ` @ ${formatDuration(hook.timestamp)}` : ""} —{" "}
                {hook.description}
              </li>
            ))}
          </ul>
        </Section>

        <Section icon={TrendingUp} title="Pacing">
          <p className="text-sm text-muted">
            <span className="font-medium text-foreground">{insights.pacing.overall}</span>
            {insights.pacing.cutsPerMinute != null
              ? ` · ~${insights.pacing.cutsPerMinute} cuts/min`
              : ""}
          </p>
          <p className="text-sm text-muted">{insights.pacing.notes}</p>
        </Section>

        <Section icon={Layers} title="Scenes">
          <ol className="flex flex-col gap-2">
            {insights.scenes.map((scene) => (
              <li key={scene.index} className="text-sm text-muted">
                <span className="font-medium text-foreground">{scene.index + 1}.</span>{" "}
                {formatDuration(scene.start)}–{formatDuration(scene.end)} · {scene.purpose} —{" "}
                {scene.summary}
              </li>
            ))}
          </ol>
        </Section>

        <Section icon={Repeat2} title="Transitions">
          <ul className="flex flex-col gap-1.5">
            {insights.transitions.map((t, i) => (
              <li key={i} className="text-sm text-muted">
                <span className="font-medium text-foreground">{t.type}</span> — {t.notes}
              </li>
            ))}
          </ul>
        </Section>

        <Section icon={MessageSquareQuote} title="Narration">
          <p className="text-sm text-muted">
            <span className="font-medium text-foreground">{insights.narration.tone}</span> ·{" "}
            {insights.narration.style}
          </p>
          <p className="text-sm text-muted">{insights.narration.observations}</p>
        </Section>

        <Section icon={Sparkles} title="Visual patterns">
          <ul className="flex flex-col gap-1.5">
            {insights.visualPatterns.map((p, i) => (
              <li key={i} className="text-sm text-muted">
                <span className="font-medium text-foreground">{p.pattern}</span> — {p.description}
              </li>
            ))}
          </ul>
        </Section>
      </CardContent>
    </Card>
  );
}
