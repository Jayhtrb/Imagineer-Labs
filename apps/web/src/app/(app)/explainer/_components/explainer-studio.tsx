"use client";

import { useActionState, useState } from "react";
import { Eye, Film } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import type { TemplateConfig } from "@/lib/browser-render/explainer-templates";
import { defaultValues, renderTemplate } from "@/lib/browser-render/explainer-templates";
import { submitExplainerRenderAction, type ExplainerActionState } from "../actions";

interface Props {
  templates: TemplateConfig[];
}

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";

export function ExplainerStudio({ templates }: Props) {
  const first = templates[0];
  const [selectedId, setSelectedId] = useState<string>(first?.id ?? "");
  const [values, setValues] = useState<Record<string, string>>(() =>
    first ? defaultValues(first) : {},
  );
  const [durationSeconds, setDurationSeconds] = useState<number>(
    first?.defaultDurationSeconds ?? 4,
  );
  const [previewHtml, setPreviewHtml] = useState<string>("");
  const [state, action, pending] = useActionState<ExplainerActionState, FormData>(
    submitExplainerRenderAction,
    {},
  );

  const template = templates.find((t) => t.id === selectedId) ?? first;

  function selectTemplate(next: TemplateConfig) {
    setSelectedId(next.id);
    setValues(defaultValues(next));
    setDurationSeconds(next.defaultDurationSeconds);
    setPreviewHtml("");
  }

  function handleFieldChange(key: string, val: string) {
    setValues((prev) => ({ ...prev, [key]: val }));
  }

  function handlePreview() {
    if (!template) return;
    const html = renderTemplate(template.id as Parameters<typeof renderTemplate>[0], values);
    setPreviewHtml(html);
  }

  if (!template) return null;

  return (
    <div className="flex flex-col gap-6">
      {/* Template picker */}
      <section className="rounded-[24px] p-6 glass">
        <h2 className="mb-4 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
          Template
        </h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {templates.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => selectTemplate(t)}
              className={[
                "flex flex-col gap-1 rounded-[18px] border p-3.5 text-left transition-all",
                selectedId === t.id
                  ? "border-orange-500/40 bg-[linear-gradient(145deg,#fff3ec,#ffe7da)] text-foreground shadow-[0_10px_20px_-14px_rgba(255,70,60,0.6),inset_0_1px_0_rgba(255,255,255,0.9)]"
                  : "border-white/80 bg-[linear-gradient(145deg,#fbfbfd,#e9ebf1)] text-muted shadow-[5px_5px_12px_rgba(160,165,180,0.3),-5px_-5px_12px_rgba(255,255,255,0.9)] hover:text-foreground",
              ].join(" ")}
            >
              <span className="text-sm font-bold">{t.label}</span>
              <span className="line-clamp-2 text-xs opacity-70">{t.description}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Fields */}
      <section className="rounded-[24px] p-6 glass">
        <h2 className="mb-4 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
          Content
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {template.fields.map((field) => (
            <div key={field.key} className={field.type === "textarea" ? "sm:col-span-2" : ""}>
              <label className="mb-1.5 block text-[13px] font-semibold text-foreground/80">
                {field.label}
              </label>
              {field.type === "textarea" ? (
                <textarea
                  rows={3}
                  className={`${FIELD} resize-none`}
                  placeholder={field.placeholder}
                  value={values[field.key] ?? field.defaultValue}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              ) : field.type === "color" ? (
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    className="h-10 w-16 cursor-pointer rounded-[12px] p-1 neo-field"
                    value={values[field.key] ?? field.defaultValue}
                    onChange={(e) => handleFieldChange(field.key, e.target.value)}
                  />
                  <span className="font-mono text-xs text-muted">
                    {values[field.key] ?? field.defaultValue}
                  </span>
                </div>
              ) : field.type === "number" ? (
                <input
                  type="number"
                  min={field.min}
                  max={field.max}
                  className={FIELD}
                  value={values[field.key] ?? field.defaultValue}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              ) : (
                <input
                  type="text"
                  className={FIELD}
                  placeholder={field.placeholder}
                  value={values[field.key] ?? field.defaultValue}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              )}
            </div>
          ))}

          {/* Duration */}
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-foreground/80">
              Duration (seconds)
            </label>
            <input
              type="number"
              min={1}
              max={300}
              className={FIELD}
              value={durationSeconds}
              onChange={(e) => setDurationSeconds(Number(e.target.value))}
            />
          </div>
        </div>
      </section>

      {/* Preview */}
      <section className="rounded-[24px] p-6 glass">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">Preview</h2>
          <Button variant="secondary" size="sm" type="button" onClick={handlePreview}>
            <Eye className="h-4 w-4" aria-hidden="true" />
            Refresh preview
          </Button>
        </div>
        {previewHtml ? (
          <div
            className="overflow-hidden rounded-[18px] border border-white/60 bg-[#0e1022] shadow-[inset_0_2px_10px_rgba(0,0,0,0.45)]"
            style={{ aspectRatio: "16/9" }}
          >
            <iframe
              srcDoc={previewHtml}
              className="h-full w-full"
              style={{ transform: "scale(1)", transformOrigin: "top left" }}
              sandbox="allow-scripts"
              title="Explainer preview"
            />
          </div>
        ) : (
          <div
            className="flex items-center justify-center rounded-[18px] border border-dashed border-border-strong bg-white/45 text-sm text-muted"
            style={{ aspectRatio: "16/9" }}
          >
            Click &ldquo;Refresh preview&rdquo; to see your explainer
          </div>
        )}
      </section>

      {/* Submit */}
      <form action={action}>
        <input type="hidden" name="templateId" value={template.id} />
        <input type="hidden" name="durationSeconds" value={durationSeconds} />
        {template.fields.map((field) => (
          <input
            key={field.key}
            type="hidden"
            name={`field_${field.key}`}
            value={values[field.key] ?? field.defaultValue}
          />
        ))}

        <div className="flex flex-col gap-3">
          <FormFeedback
            state={{
              error: state.error,
              message: state.ok
                ? "Render queued! Check the Recent Renders panel for status."
                : undefined,
            }}
          />
          <Button type="submit" disabled={pending} size="lg" className="w-full sm:w-auto">
            <Film className="h-5 w-5" aria-hidden="true" />
            {pending ? "Queuing render…" : "Render explainer video"}
          </Button>
        </div>
      </form>
    </div>
  );
}
