"use client";

import { useActionState, useMemo, useState } from "react";
import { Film, Play, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import type { ExplainerStyleSummary } from "@/lib/explainer-video/styles";
import { submitExplainerStyleRenderAction, type ExplainerStyleActionState } from "../actions";

interface Props {
  styles: ExplainerStyleSummary[];
}

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";

export function ExplainerStyleGallery({ styles }: Props) {
  const [query, setQuery] = useState("");
  const [station, setStation] = useState<string>("all");
  const [selectedId, setSelectedId] = useState<string>(styles[0]?.id ?? "");
  const [aspect, setAspect] = useState<"16:9" | "9:16">("16:9");
  const [durationSeconds, setDurationSeconds] = useState<number>(styles[0]?.durationSeconds ?? 12);
  const [state, action, pending] = useActionState<ExplainerStyleActionState, FormData>(
    submitExplainerStyleRenderAction,
    {},
  );

  const stations = useMemo(() => {
    const map = new Map<string, string>();
    for (const style of styles) map.set(style.station, style.stationTitle);
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [styles]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return styles.filter((style) => {
      if (station !== "all" && style.station !== station) return false;
      if (!needle) return true;
      return (
        style.title.toLowerCase().includes(needle) ||
        style.id.toLowerCase().includes(needle) ||
        style.tagline.toLowerCase().includes(needle) ||
        style.demoTitle.toLowerCase().includes(needle)
      );
    });
  }, [query, station, styles]);

  const selected = styles.find((style) => style.id === selectedId) ?? filtered[0] ?? styles[0];

  function selectStyle(style: ExplainerStyleSummary) {
    setSelectedId(style.id);
    setDurationSeconds(style.durationSeconds);
  }

  if (!selected) {
    return (
      <section className="rounded-[24px] p-6 glass">
        <p className="text-sm text-muted">
          The Explainer Video style library is not vendored on this host.
        </p>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-5 rounded-[24px] p-6 glass">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            Explainer Video style library
          </h2>
          <p className="mt-1 text-sm text-muted">
            {styles.length} deterministic Three.js / Canvas / WebGL templates. Pick a look, preview
            it, and render through the existing browser renderer.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-full border border-white/70 bg-white/60 p-1">
          {(["16:9", "9:16"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setAspect(value)}
              className={[
                "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
                aspect === value
                  ? "bg-orange-500 text-white shadow-sm"
                  : "text-muted hover:text-foreground",
              ].join(" ")}
            >
              {value}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-[1fr_220px]">
        <label className="relative block">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-subtle"
            aria-hidden="true"
          />
          <input
            type="search"
            className={`${FIELD} pl-9`}
            placeholder="Search styles, e.g. vox, cosmos, finance…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search explainer styles"
          />
        </label>
        <select
          className={FIELD}
          value={station}
          onChange={(event) => setStation(event.target.value)}
          aria-label="Filter by category"
        >
          <option value="all">All categories ({styles.length})</option>
          {stations.map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <div className="max-h-[520px] overflow-y-auto pr-1">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {filtered.map((style) => (
              <button
                key={style.id}
                type="button"
                onClick={() => selectStyle(style)}
                className={[
                  "flex flex-col gap-1 rounded-[16px] border p-3 text-left transition-all",
                  selected.id === style.id
                    ? "border-orange-500/40 bg-[linear-gradient(145deg,#fff3ec,#ffe7da)] text-foreground shadow-[0_10px_20px_-14px_rgba(255,70,60,0.6),inset_0_1px_0_rgba(255,255,255,0.9)]"
                    : "border-white/80 bg-[linear-gradient(145deg,#fbfbfd,#e9ebf1)] text-muted shadow-[5px_5px_12px_rgba(160,165,180,0.3),-5px_-5px_12px_rgba(255,255,255,0.9)] hover:text-foreground",
                ].join(" ")}
              >
                <span className="flex items-center gap-1.5">
                  {style.palette.slice(0, 3).map((color, index) => (
                    <span
                      key={`${style.id}-${index}`}
                      className="h-2.5 w-2.5 rounded-full border border-black/10"
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </span>
                <span className="line-clamp-2 text-xs leading-snug font-bold">{style.title}</span>
                <span className="line-clamp-1 text-[10px] opacity-70">
                  {style.stationTitle} · {style.durationSeconds}s
                </span>
              </button>
            ))}
          </div>
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">No styles match that search.</p>
          ) : null}
        </div>

        <div className="flex flex-col gap-3">
          <div
            className="overflow-hidden rounded-[18px] border border-white/60 bg-[#0e1022] shadow-[inset_0_2px_10px_rgba(0,0,0,0.45)]"
            style={{ aspectRatio: aspect === "9:16" ? "9/16" : "16/9", maxHeight: 460 }}
          >
            <iframe
              id="explainer-style-preview-frame"
              key={`${selected.id}-${aspect}`}
              src={`/sandbox/explainer-video/styles/${selected.id}/demo?aspect=${aspect}`}
              className="h-full w-full"
              sandbox="allow-scripts allow-same-origin"
              title={`Explainer style preview: ${selected.title}`}
            />
          </div>

          <div>
            <h3 className="text-base font-bold text-foreground">{selected.title}</h3>
            <p className="mt-0.5 text-xs text-muted">
              {selected.stationTitle} · demo “{selected.demoTitle}” · {selected.durationSeconds}s @{" "}
              {selected.fps}fps
            </p>
            <p className="mt-1.5 text-sm text-muted">{selected.tagline}</p>
            <p className="mt-1.5 text-[11px] text-subtle">
              {selected.tech.slice(0, 4).join(" · ")}
            </p>
          </div>

          <form action={action} className="flex flex-col gap-3">
            <input type="hidden" name="styleId" value={selected.id} />
            <input type="hidden" name="aspect" value={aspect} />
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label
                  htmlFor="explainer-style-duration"
                  className="mb-1.5 block text-[13px] font-semibold text-foreground/80"
                >
                  Duration (seconds)
                </label>
                <input
                  id="explainer-style-duration"
                  type="number"
                  name="durationSeconds"
                  min={1}
                  max={300}
                  className={`${FIELD} w-32`}
                  value={durationSeconds}
                  onChange={(event) => setDurationSeconds(Number(event.target.value))}
                />
              </div>
              <Button type="submit" disabled={pending} size="lg">
                <Film className="h-5 w-5" aria-hidden="true" />
                {pending ? "Queuing render…" : "Render with this style"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                onClick={() => {
                  const frame = document.getElementById(
                    "explainer-style-preview-frame",
                  ) as HTMLIFrameElement | null;
                  frame?.contentWindow?.location.reload();
                }}
              >
                <Play className="h-4 w-4" aria-hidden="true" />
                Replay
              </Button>
            </div>
            <FormFeedback
              state={{
                error: state.error,
                message: state.ok
                  ? `Render queued (${selected.id}). Check Recent Renders for status.`
                  : undefined,
              }}
            />
          </form>
        </div>
      </div>
    </section>
  );
}
