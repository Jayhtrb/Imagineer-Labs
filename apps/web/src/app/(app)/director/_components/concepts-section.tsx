"use client";

import { PLATFORM_IDS, PLATFORM_PRESETS, type CreativeDocument } from "@imagineer/director";
import { Check, Pencil, RefreshCw, Sparkles, Wand2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { OpForm, type SessionRef } from "./op-form";

export function ConceptsSection({
  session,
  doc,
  canEdit,
}: {
  session: SessionRef;
  doc: CreativeDocument;
  canEdit: boolean;
}) {
  const selected = doc.concepts.find((c) => c.id === doc.selectedConceptId);
  return (
    <div className="flex flex-col gap-4">
      {doc.concepts.length === 0 ? (
        <p className="text-sm text-muted">
          Start by generating concepts — each comes with three hooks in different styles.
        </p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {doc.concepts.map((concept) => {
            const isSelected = concept.id === doc.selectedConceptId;
            return (
              <li
                key={concept.id}
                className={cn(
                  "rounded-lg border p-4",
                  isSelected
                    ? "border-orange-500/50 bg-orange-500/5"
                    : "border-border bg-surface-raised",
                )}
                aria-label={`Concept ${concept.title}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold">{concept.title}</h3>
                  {isSelected && <Badge tone="orange">Selected</Badge>}
                </div>
                <p className="mt-1 text-sm text-muted">{concept.logline}</p>
                <p className="mt-1 text-xs text-subtle">{concept.angle}</p>
                <ul className="mt-3 flex flex-col gap-2">
                  {concept.hooks.map((hook) => (
                    <HookRow
                      key={hook.id}
                      session={session}
                      conceptId={concept.id}
                      hook={hook}
                      selected={isSelected && hook.id === doc.selectedHookId}
                      canEdit={canEdit}
                    />
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && (
        <OpForm
          session={session}
          op="generate_concepts"
          label={doc.concepts.length ? "More concepts" : "Generate concepts"}
          pendingLabel="Thinking…"
          icon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          variant={doc.concepts.length ? "secondary" : "primary"}
          size="md"
        />
      )}

      {selected && (
        <div className="rounded-lg border border-border p-4">
          <h3 className="text-sm font-semibold">Platform variations</h3>
          <p className="mt-0.5 text-xs text-subtle">
            Adapt the selected concept and hook for other platforms. Applying one changes the
            format, duration and opening.
          </p>
          {doc.variations.filter((v) => v.conceptId === selected.id).length > 0 && (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {doc.variations
                .filter((v) => v.conceptId === selected.id)
                .map((v) => (
                  <li
                    key={v.id}
                    className="rounded-md border border-border bg-surface-raised p-3 text-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{PLATFORM_PRESETS[v.platform].name}</span>
                      <span className="text-xs text-subtle">
                        {PLATFORM_PRESETS[v.platform].aspect} · {v.durationSeconds}s
                      </span>
                    </div>
                    <p className="mt-1 text-foreground">“{v.hook}”</p>
                    {v.notes && <p className="mt-1 text-xs text-subtle">{v.notes}</p>}
                    {canEdit && doc.storyboard && (
                      <OpForm
                        session={session}
                        op="apply_variation"
                        fields={{ variationId: v.id }}
                        label="Apply to storyboard"
                        className="mt-2"
                        showFeedback={false}
                      />
                    )}
                  </li>
                ))}
            </ul>
          )}
          {canEdit && (
            <OpForm
              session={session}
              op="generate_variations"
              label="Create variations"
              icon={<Wand2 className="h-3.5 w-3.5" aria-hidden="true" />}
              className="mt-3"
            >
              <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
                <legend className="sr-only">Platforms</legend>
                {PLATFORM_IDS.filter((p) => p !== "custom" && p !== doc.brief.platform).map((p) => (
                  <label key={p} className="flex items-center gap-1.5 text-xs text-muted">
                    <input
                      type="checkbox"
                      name="platforms"
                      value={p}
                      defaultChecked={["tiktok", "linkedin"].includes(p)}
                      className="h-3.5 w-3.5 accent-orange-500"
                    />
                    {PLATFORM_PRESETS[p].name}
                  </label>
                ))}
              </fieldset>
            </OpForm>
          )}
        </div>
      )}
    </div>
  );
}

function HookRow({
  session,
  conceptId,
  hook,
  selected,
  canEdit,
}: {
  session: SessionRef;
  conceptId: string;
  hook: { id: string; text: string; style: string };
  selected: boolean;
  canEdit: boolean;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "regen">("view");
  return (
    <li
      className={cn(
        "rounded-md border px-3 py-2",
        selected ? "border-orange-500/50" : "border-border",
      )}
    >
      <div className="flex items-start gap-2">
        <p className="flex-1 text-sm">
          <span className="mr-1.5 text-[10px] tracking-wide text-subtle uppercase">
            {hook.style.replace("_", " ")}
          </span>
          {hook.text}
        </p>
        {selected && (
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-orange-300" aria-label="Selected hook" />
        )}
      </div>
      {canEdit && (
        <div className="mt-2 flex flex-wrap items-start gap-2">
          {!selected && (
            <OpForm
              session={session}
              op="select_hook"
              fields={{ conceptId, hookId: hook.id }}
              label="Use this hook"
              variant="ghost"
              showFeedback={false}
            />
          )}
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-muted hover:text-foreground"
            onClick={() => setMode(mode === "edit" ? "view" : "edit")}
          >
            <Pencil className="h-3 w-3" aria-hidden="true" /> Edit
          </button>
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-muted hover:text-foreground"
            onClick={() => setMode(mode === "regen" ? "view" : "regen")}
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Regenerate
          </button>
        </div>
      )}
      {mode === "edit" && (
        <OpForm
          session={session}
          op="edit_hook"
          fields={{ conceptId, hookId: hook.id }}
          label="Save hook"
          onDone={() => setMode("view")}
          className="mt-2"
        >
          <Input name="text" defaultValue={hook.text} maxLength={160} aria-label="Hook text" />
        </OpForm>
      )}
      {mode === "regen" && (
        <OpForm
          session={session}
          op="regenerate_hook"
          fields={{ conceptId, hookId: hook.id }}
          label="Regenerate hook"
          pendingLabel="Writing…"
          onDone={() => setMode("view")}
          className="mt-2"
        >
          <Input
            name="instruction"
            maxLength={300}
            placeholder="Optional direction, e.g. “make it a question”"
            aria-label="Hook instruction"
          />
        </OpForm>
      )}
    </li>
  );
}
