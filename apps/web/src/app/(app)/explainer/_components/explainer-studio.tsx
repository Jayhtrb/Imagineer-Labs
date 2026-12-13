"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Film, Eye, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import type { TemplateConfig } from "@/lib/browser-render/explainer-templates";
import { defaultValues, renderTemplate } from "@/lib/browser-render/explainer-templates";
import { submitExplainerRenderAction, type ExplainerActionState } from "../actions";

interface Props {
  templates: TemplateConfig[];
}

export function ExplainerStudio({ templates }: Props) {
  const [selectedId, setSelectedId] = useState<string>(templates[0]?.id ?? "");
  const [values, setValues] = useState<Record<string, string>>({});
  const [durationSeconds, setDurationSeconds] = useState(4);
  const [previewHtml, setPreviewHtml] = useState<string>("");
  const [state, action, pending] = useActionState<ExplainerActionState, FormData>(
    submitExplainerRenderAction,
    {},
  );

  const template = templates.find((t) => t.id === selectedId) ?? templates[0];

  // Reset field values when template changes
  useEffect(() => {
    if (template) {
      setValues(defaultValues(template));
      setDurationSeconds(template.defaultDurationSeconds);
    }
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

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
      <section className="rounded-xl border border-border bg-surface-raised p-6">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">Template</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {templates.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSelectedId(t.id)}
              className={[
                "flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
                selectedId === t.id
                  ? "border-orange-500/60 bg-orange-500/10 text-foreground"
                  : "border-border bg-surface hover:border-border-strong hover:bg-surface-raised text-muted hover:text-foreground",
              ].join(" ")}
            >
              <span className="text-sm font-semibold">{t.label}</span>
              <span className="text-xs line-clamp-2 opacity-70">{t.description}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Fields */}
      <section className="rounded-xl border border-border bg-surface-raised p-6">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">Content</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {template.fields.map((field) => (
            <div key={field.key} className={field.type === "textarea" ? "sm:col-span-2" : ""}>
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {field.label}
              </label>
              {field.type === "textarea" ? (
                <textarea
                  rows={3}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-orange-500/60 focus:outline-none focus:ring-1 focus:ring-orange-500/40 resize-none"
                  placeholder={field.placeholder}
                  value={values[field.key] ?? field.defaultValue}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              ) : field.type === "color" ? (
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    className="h-9 w-16 cursor-pointer rounded border border-border bg-surface"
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
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:outline-none focus:ring-1 focus:ring-orange-500/40"
                  value={values[field.key] ?? field.defaultValue}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              ) : (
                <input
                  type="text"
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-orange-500/60 focus:outline-none focus:ring-1 focus:ring-orange-500/40"
                  placeholder={field.placeholder}
                  value={values[field.key] ?? field.defaultValue}
                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                />
              )}
            </div>
          ))}

          {/* Duration */}
          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              Duration (seconds)
            </label>
            <input
              type="number"
              min={1}
              max={300}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:outline-none focus:ring-1 focus:ring-orange-500/40"
              value={durationSeconds}
              onChange={(e) => setDurationSeconds(Number(e.target.value))}
            />
          </div>
        </div>
      </section>

      {/* Preview */}
      <section className="rounded-xl border border-border bg-surface-raised p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted">Preview</h2>
          <Button variant="secondary" size="sm" type="button" onClick={handlePreview}>
            <Eye className="h-4 w-4" aria-hidden="true" />
            Refresh preview
          </Button>
        </div>
        {previewHtml ? (
          <div className="overflow-hidden rounded-lg border border-border" style={{ aspectRatio: "16/9" }}>
            <iframe
              srcDoc={previewHtml}
              className="w-full h-full"
              style={{ transform: "scale(1)", transformOrigin: "top left" }}
              sandbox="allow-scripts"
              title="Explainer preview"
            />
          </div>
        ) : (
          <div
            className="flex items-center justify-center rounded-lg border border-dashed border-border bg-surface text-sm text-muted"
            style={{ aspectRatio: "16/9" }}
          >
            Click "Refresh preview" to see your explainer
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
              message: state.ok ? "Render queued! Check the Recent Renders panel for status." : undefined,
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
