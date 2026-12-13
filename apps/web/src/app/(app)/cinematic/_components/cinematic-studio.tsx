"use client";

import { useActionState, useEffect, useState } from "react";
import { Film } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import type { CinematicTemplateConfig } from "@/lib/browser-render/cinematic-templates";
import {
  defaultCinematicValues,
  renderCinematicTemplate,
} from "@/lib/browser-render/cinematic-templates";
import {
  submitCinematicRenderAction,
  type CinematicActionState,
} from "../actions";

interface Props {
  templates: CinematicTemplateConfig[];
}

export function CinematicStudio({ templates }: Props) {
  const [selectedId, setSelectedId] = useState<string>(templates[0]?.id ?? "");
  const [values, setValues] = useState<Record<string, string>>({});
  const [durationSeconds, setDurationSeconds] = useState(5);
  const [previewHtml, setPreviewHtml] = useState<string>("");
  const [state, action, pending] = useActionState<CinematicActionState, FormData>(
    submitCinematicRenderAction,
    {},
  );

  const template = templates.find((t) => t.id === selectedId) ?? templates[0];

  useEffect(() => {
    if (template) {
      setValues(defaultCinematicValues(template));
      setDurationSeconds(template.defaultDurationSeconds);
      setPreviewHtml("");
    }
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  function handleFieldChange(key: string, val: string) {
    setValues((prev) => ({ ...prev, [key]: val }));
  }

  function handlePreview() {
    if (!template) return;
    const html = renderCinematicTemplate(
      template.id as Parameters<typeof renderCinematicTemplate>[0],
      values,
    );
    setPreviewHtml(html);
  }

  if (!template) return null;

  return (
    <div className="flex flex-col gap-6">
      {/* Template picker */}
      <section className="rounded-xl border border-border bg-surface-raised p-6">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">Scene</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {templates.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSelectedId(t.id)}
              className={[
                "flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
                selectedId === t.id
                  ? "border-violet-500/60 bg-violet-500/10 text-foreground"
                  : "border-border bg-surface hover:border-border-strong hover:bg-surface-raised text-muted hover:text-foreground",
              ].join(" ")}
            >
              <span className="text-sm font-semibold">{t.label}</span>
              <span className="text-xs line-clamp-2 opacity-70">{t.description}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Fields + preview */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-surface-raised p-6">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">
            Parameters
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {template.fields.map((field) => (
              <div key={field.key}>
                <label className="mb-1.5 block text-sm font-medium text-foreground">
                  {field.label}
                </label>
                {field.type === "color" ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={values[field.key] ?? field.defaultValue}
                      onChange={(e) => handleFieldChange(field.key, e.target.value)}
                      className="h-9 w-12 cursor-pointer rounded border border-border bg-transparent p-0.5"
                    />
                    <span className="text-xs text-muted font-mono">
                      {values[field.key] ?? field.defaultValue}
                    </span>
                  </div>
                ) : field.type === "number" ? (
                  <input
                    type="number"
                    min={field.min}
                    max={field.max}
                    value={values[field.key] ?? field.defaultValue}
                    onChange={(e) => handleFieldChange(field.key, e.target.value)}
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-violet-500 focus:outline-none"
                  />
                ) : (
                  <input
                    type="text"
                    value={values[field.key] ?? field.defaultValue}
                    onChange={(e) => handleFieldChange(field.key, e.target.value)}
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-violet-500 focus:outline-none"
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
                value={durationSeconds}
                onChange={(e) => setDurationSeconds(Number(e.target.value))}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-violet-500 focus:outline-none"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handlePreview}
            className="mt-5 flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-muted hover:border-border-strong hover:text-foreground transition-colors"
          >
            Preview scene
          </button>
        </section>

        {/* Live preview */}
        <section className="rounded-xl border border-border bg-surface-raised p-6">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">
            Preview
          </h2>
          {previewHtml ? (
            <div className="relative overflow-hidden rounded-lg border border-border" style={{ paddingBottom: "56.25%" }}>
              <iframe
                sandbox="allow-scripts"
                srcDoc={previewHtml}
                className="absolute inset-0 h-full w-full"
                title="Cinematic scene preview"
              />
            </div>
          ) : (
            <div className="flex items-center justify-center rounded-lg border border-dashed border-border bg-surface aspect-video text-sm text-muted">
              Click &ldquo;Preview scene&rdquo; to see a live preview
            </div>
          )}
        </section>
      </div>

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

        <div className="rounded-xl border border-border bg-surface-raised p-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-foreground">
              {template.label} · {template.width}×{template.height} · {template.fps}fps · {durationSeconds}s
            </p>
            <p className="mt-0.5 text-xs text-muted">
              {durationSeconds * template.fps} frames · queued to browser render
            </p>
          </div>
          <Button type="submit" disabled={pending} className="gap-2">
            <Film className="h-4 w-4" />
            {pending ? "Queuing…" : "Render Scene"}
          </Button>
        </div>

        <FormFeedback
          state={{
            error: state.error,
            message: state.ok
              ? `Render queued! Job ID: ${state.jobId}`
              : undefined,
          }}
        />
      </form>
    </div>
  );
}
