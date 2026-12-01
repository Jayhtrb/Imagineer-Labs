"use client";

import { Loader2 } from "lucide-react";
import { useActionState, useEffect, type ReactNode } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { cn } from "@/lib/utils";
import { directorOperationAction, type DirectorActionState } from "../actions";

export interface SessionRef {
  sessionId: string;
  versionId: string;
}

/**
 * A form that runs one Director operation against the version the user is
 * looking at. Fields are passed as hidden inputs; children add visible inputs.
 */
export function OpForm({
  session,
  op,
  fields = {},
  label,
  pendingLabel = "Working…",
  icon,
  variant = "secondary",
  size = "sm",
  children,
  className,
  disabled,
  onDone,
  showFeedback = true,
}: {
  session: SessionRef;
  op: string;
  fields?: Record<string, string>;
  label: ReactNode;
  pendingLabel?: string;
  icon?: ReactNode;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  children?: ReactNode;
  className?: string;
  disabled?: boolean;
  onDone?: () => void;
  showFeedback?: boolean;
}) {
  const [state, action, pending] = useActionState<DirectorActionState, FormData>(
    directorOperationAction,
    {},
  );
  useEffect(() => {
    if (state.ok) onDone?.();
  }, [state, onDone]);
  return (
    <form action={action} className={cn("flex flex-col gap-2", className)}>
      <input type="hidden" name="sessionId" value={session.sessionId} />
      <input type="hidden" name="versionId" value={session.versionId} />
      <input type="hidden" name="op" value={op} />
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      <Button
        type="submit"
        variant={variant}
        size={size}
        disabled={pending || disabled}
        className="self-start"
      >
        {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : icon}
        {pending ? pendingLabel : label}
      </Button>
      {showFeedback && <FormFeedback state={state} />}
    </form>
  );
}
