import { Badge } from "@/components/ui/badge";
import type { SkillSummary } from "@/lib/skills/service";
import { PLATFORM_LABELS, SKILL_KIND_LABELS } from "@/lib/skills/schemas";

/** Renders an arbitrary skill-content object readably (beats, acts, steps, …). */
function ContentValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    return (
      <ul className="space-y-2">
        {value.map((item, i) => (
          <li key={i} className="rounded-md border border-border bg-surface-raised/40 p-3">
            {item && typeof item === "object" ? (
              <dl className="space-y-1.5">
                {Object.entries(item as Record<string, unknown>).map(([key, v]) => (
                  <div key={key}>
                    <dt className="text-xs font-medium tracking-wide text-subtle">{key}</dt>
                    <dd className="mt-0.5 text-sm text-foreground">
                      {v && typeof v === "object" ? <ContentValue value={v} /> : String(v)}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <span className="text-sm text-foreground">{String(item)}</span>
            )}
          </li>
        ))}
      </ul>
    );
  }
  if (value && typeof value === "object") {
    return (
      <dl className="space-y-2">
        {Object.entries(value as Record<string, unknown>).map(([key, v]) => (
          <div key={key}>
            <dt className="text-xs font-medium tracking-wide text-subtle">{key}</dt>
            <dd className="mt-0.5 text-sm text-foreground">
              {v && typeof v === "object" ? <ContentValue value={v} /> : String(v)}
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span className="text-sm text-foreground">{String(value)}</span>;
}

export function SkillDetail({ skill }: { skill: SkillSummary }) {
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={skill.workspaceId === null ? "purple" : "neutral"}>
            {skill.workspaceId === null ? "Built-in" : "Workspace"}
          </Badge>
          <Badge tone="orange">{SKILL_KIND_LABELS[skill.kind]}</Badge>
          {skill.platform && <Badge>{PLATFORM_LABELS[skill.platform]}</Badge>}
        </div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">{skill.name}</h2>
        {skill.description && <p className="text-sm text-muted">{skill.description}</p>}
      </div>

      {skill.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {skill.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-border bg-surface-raised px-2.5 py-0.5 text-xs text-muted"
            >
              {tag}
            </span>
          ))}
        </div>
      )}

      <div>
        <h3 className="mb-2 text-xs font-semibold tracking-wide text-subtle uppercase">Content</h3>
        <ContentValue value={skill.content} />
      </div>
    </div>
  );
}
