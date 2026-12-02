import type { Scores } from "@imagineer/skills";

const DIMENSIONS: Array<{ key: keyof Omit<Scores, "overall">; label: string }> = [
  { key: "hookStrength", label: "Hook strength" },
  { key: "retention", label: "Retention" },
  { key: "clarity", label: "Clarity" },
  { key: "platformFit", label: "Platform fit" },
];

/** Compact 0–100 score summary with the overall number highlighted. */
export function ScoreCard({ scores }: { scores: Scores }) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="flex min-w-[5rem] flex-col items-center rounded-lg border border-orange-500/30 bg-orange-500/10 px-4 py-3">
        <span className="text-3xl font-bold text-orange-300 tabular-nums">{scores.overall}</span>
        <span className="text-xs text-subtle">overall</span>
      </div>
      <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
        {DIMENSIONS.map((d) => (
          <div
            key={d.key}
            className="rounded-md border border-border bg-surface-raised/50 px-3 py-2"
          >
            <div className="text-base font-semibold text-foreground tabular-nums">
              {scores[d.key]}
            </div>
            <div className="text-xs text-subtle">{d.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
