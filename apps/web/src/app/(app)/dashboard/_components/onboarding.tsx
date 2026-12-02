"use client";

import Link from "next/link";
import { Check } from "lucide-react";
import { buttonClassName } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface OnboardingStep {
  id: number;
  title: string;
  description: string;
  href: string;
  cta: string;
  done: boolean;
}

export function Onboarding({
  hasProvider,
  hasProject,
  hasRender,
}: {
  hasProvider: boolean;
  hasProject: boolean;
  hasRender: boolean;
}) {
  const steps: OnboardingStep[] = [
    {
      id: 1,
      title: "Connect a provider",
      description: "Add an API key so the AI Director can generate.",
      href: "/api-hub",
      cta: "Open API Hub",
      done: hasProvider,
    },
    {
      id: 2,
      title: "Create a project",
      description: "Projects group the compositions for one piece of work.",
      href: "/projects",
      cta: "Create a project",
      done: hasProject,
    },
    {
      id: 3,
      title: "Run the AI Director",
      description: "Turn an idea into a storyboard, then render it.",
      href: "/director",
      cta: "Open Director",
      done: hasRender,
    },
  ];

  return (
    <Card className="overflow-hidden">
      <div className="h-1 bg-brand-gradient" aria-hidden="true" />
      <CardHeader>
        <CardTitle>Get started</CardTitle>
        <CardDescription>Three steps to your first video.</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col gap-4">
          {steps.map((step) => (
            <li key={step.id} className="flex items-center gap-4">
              <span
                aria-hidden="true"
                className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-sm",
                  step.done
                    ? "border-success/40 bg-success/10 text-success"
                    : "border-border bg-surface-raised text-subtle",
                )}
              >
                {step.done ? <Check className="h-4 w-4" /> : step.id}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">{step.title}</p>
                <p className="text-xs text-subtle">{step.description}</p>
              </div>
              <Link
                href={step.href}
                className={buttonClassName({
                  variant: step.done ? "ghost" : "secondary",
                  size: "sm",
                })}
              >
                {step.done ? "Done" : step.cta}
              </Link>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
