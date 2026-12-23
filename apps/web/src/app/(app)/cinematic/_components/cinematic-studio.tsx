"use client";

import { useActionState, useState } from "react";
import { Film, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import type { CinematicTemplateConfig } from "@/lib/browser-render/cinematic-templates";
import {
  defaultCinematicValues,
  renderCinematicTemplate,
} from "@/lib/browser-render/cinematic-templates";
import { submitCinematicRenderAction, type CinematicActionState } from "../actions";

interface Props {
  templates: CinematicTemplateConfig[];
}

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";

export function CinematicStudio({ templates }: Props) {
  const first = templates[0];
  const [selectedId, setSelectedId] = useState<string>(first?.id ?? "");
  const [values, setValues] = useState<Record<string, string>>(() =>
    first ? defaultCinematicValues(first) : {},
  );
  const [durationSeconds, setDurationSeconds] = useState<number>(
    first?.defaultDurationSeconds ?? 5,
  );
  const [previewHtml, setPreviewHtml] = useState<string>("");
  const [state, action, pending] = useActionState<CinematicActionState, FormData>(
    submitCinematicRenderAction,
    {},
  );

  const template = templates.find((t) => t.id === selectedId) ?? first;

  function selectTemplate(next: CinematicTemplateConfig) {
    setSelectedId(next.id);
    setValues(defaultCinematicValues(next));
    setDurationSeconds(next.defaultDurationSeconds);
    setPreviewHtml("");
  }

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
      <section className="rounded-[24px] p-6 glass">
        <h2 className="mb-4 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
          Scene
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

      {/* Fields + preview */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-[24px] p-6 glass">
          <h2 className="mb-4 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            Parameters
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {template.fields.map((field) => (
              <div key={field.key}>
                <label className="mb-1.5 block text-[13px] font-semibold text-foreground/80">
                  {field.label}
                </label>
                {field.type === "color" ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={values[field.key] ?? field.defaultValue}
                      onChange={(e) => handleFieldChange(field.key, e.target.value)}
                      className="h-10 w-14 cursor-pointer rounded-[12px] p-1 neo-field"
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
                    value={values[field.key] ?? field.defaultValue}
                    onChange={(e) => handleFieldChange(field.key, e.target.value)}
                    className={FIELD}
                  />
                ) : (
                  <input
                    type="text"
                    value={values[field.key] ?? field.defaultValue}
                    onChange={(e) => handleFieldChange(field.key, e.target.value)}
                    className={FIELD}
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
                value={durationSeconds}
                onChange={(e) => setDurationSeconds(Number(e.target.value))}
                className={FIELD}
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handlePreview}
            className="mt-5 inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold text-foreground neo-raised transition-colors hover:text-orange-600"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            Preview scene
          </button>
        </section>

        {/* Live preview */}
        <section className="rounded-[24px] p-6 glass">
          <h2 className="mb-4 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            Preview
          </h2>
          {previewHtml ? (
            <div
              className="relative overflow-hidden rounded-[18px] border border-white/60 bg-[#0e1022] shadow-[inset_0_2px_10px_rgba(0,0,0,0.45)]"
              style={{ paddingBottom: "56.25%" }}
            >
              <iframe
                sandbox="allow-scripts"
                srcDoc={previewHtml}
                className="absolute inset-0 h-full w-full"
                title="Cinematic scene preview"
              />
            </div>
          ) : (
            <div className="flex aspect-video items-center justify-center rounded-[18px] border border-dashed border-border-strong bg-white/45 text-sm text-muted">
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

        <div className="flex flex-col gap-4 rounded-[24px] p-6 glass sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-bold text-foreground">
              {template.label} · {template.width}×{template.height} · {template.fps}fps ·{" "}
              {durationSeconds}s
            </p>
            <p className="mt-0.5 text-xs text-muted">
              {durationSeconds * template.fps} frames · queued to browser render
            </p>
          </div>
          <Button type="submit" disabled={pending} className="gap-2">
            <Film className="h-4 w-4" aria-hidden="true" />
            {pending ? "Queuing…" : "Render Scene"}
          </Button>
        </div>

        <FormFeedback
          state={{
            error: state.error,
            message: state.ok ? `Render queued! Job ID: ${state.jobId}` : undefined,
          }}
        />
      </form>
    </div>
  );
}
