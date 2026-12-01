import { CircleAlert, CircleCheck } from "lucide-react";

export interface FeedbackState {
  error?: string;
  message?: string;
  details?: { path: string; message: string }[];
}

export function FormFeedback({ state, className }: { state: FeedbackState; className?: string }) {
  if (state.error) {
    return (
      <div
        role="alert"
        className={`rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger ${className ?? ""}`}
      >
        <p className="flex items-start gap-2">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {state.error}
        </p>
        {state.details && state.details.length > 0 && (
          <ul className="mt-2 space-y-0.5 pl-6 font-mono text-xs">
            {state.details.map((d, i) => (
              <li key={i}>
                <span className="text-danger/70">{d.path || "(root)"}</span> {d.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  if (state.message) {
    return (
      <p
        role="status"
        className={`flex items-start gap-2 rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success ${className ?? ""}`}
      >
        <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        {state.message}
      </p>
    );
  }
  return null;
}
