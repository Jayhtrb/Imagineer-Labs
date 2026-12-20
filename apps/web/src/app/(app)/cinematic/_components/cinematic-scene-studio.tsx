"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type FormEvent,
} from "react";
import Link from "next/link";
import {
  Camera,
  CheckCircle2,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/format";
import {
  CINEMATIC_MOOD_LABELS,
  CINEMATIC_MOODS,
  CINEMATIC_ORIENTATION_LABELS,
  CINEMATIC_ORIENTATIONS,
  cinematicSceneDurationSeconds,
  cinematicQualityWarnings,
  safeParseCinematicSceneSpec,
  type CinematicCameraPresetId,
  type CinematicLook,
  type CinematicOrientation,
  type CinematicQuality,
  type CinematicSceneSpec,
  type CinematicShot,
  type CinematicTemplateId,
  type CinematicTemplateInfo,
} from "@/lib/cinematic-scene/types";
import type { CinematicSceneView } from "@/lib/cinematic-scene/service";
import {
  generateCinematicSceneAction,
  refreshCinematicSceneAction,
  renderCinematicSceneAction,
  sendCinematicSceneToProductionAction,
  updateCinematicSceneAction,
} from "../scene-actions";

interface QualityOption {
  id: CinematicQuality;
  label: string;
  description: string;
  landscape: { width: number; height: number };
  portrait: { width: number; height: number };
  fps: number;
  maxDurationSeconds: number;
}

interface Props {
  initialScenes: CinematicSceneView[];
  templates: readonly CinematicTemplateInfo[];
  cameraPresets: readonly { id: CinematicCameraPresetId; label: string; description: string }[];
  qualityOptions: readonly QualityOption[];
  browserEnabled: boolean;
}

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";
const LABEL = "mb-1.5 block text-[12px] font-semibold tracking-wide text-foreground/80";
const CHIP =
  "inline-flex items-center gap-1 rounded-full border border-border bg-surface-raised px-2.5 py-1 text-[11px] font-semibold text-muted";

type NumericLookKey = Exclude<keyof CinematicLook, "mood" | "accentColor">;

const LOOK_SLIDERS: Array<{
  key: NumericLookKey;
  label: string;
  min: number;
  max: number;
  step: number;
  group: "light" | "air" | "film";
}> = [
  { key: "exposure", label: "Exposure", min: 0.6, max: 1.6, step: 0.01, group: "light" },
  { key: "contrast", label: "Contrast", min: 0.7, max: 1.4, step: 0.01, group: "light" },
  { key: "saturation", label: "Saturation", min: 0.5, max: 1.6, step: 0.01, group: "light" },
  { key: "haze", label: "Atmospheric haze", min: 0, max: 1, step: 0.01, group: "air" },
  { key: "cloudCoverage", label: "Cloud / fog density", min: 0, max: 1, step: 0.01, group: "air" },
  { key: "godRays", label: "God rays", min: 0, max: 1, step: 0.01, group: "air" },
  { key: "stars", label: "Stars / night glow", min: 0, max: 1, step: 0.01, group: "air" },
  { key: "particles", label: "Dust & particles", min: 0, max: 1, step: 0.01, group: "air" },
  { key: "bloom", label: "Bloom / halation", min: 0, max: 1, step: 0.01, group: "film" },
  { key: "grain", label: "Film grain", min: 0, max: 1, step: 0.01, group: "film" },
  { key: "vignette", label: "Vignette", min: 0, max: 1, step: 0.01, group: "film" },
];

const DEFAULT_LOOK: CinematicLook = {
  mood: "signature",
  accentColor: "#ffb27a",
  exposure: 1,
  contrast: 1.05,
  saturation: 1.05,
  haze: 0.45,
  cloudCoverage: 0.55,
  godRays: 0.6,
  bloom: 0.55,
  grain: 0.32,
  vignette: 0.45,
  stars: 0.6,
  particles: 0.5,
};

function lookForTemplate(template: CinematicTemplateInfo): CinematicLook {
  return {
    ...DEFAULT_LOOK,
    mood: template.mood,
    accentColor: template.accentColor,
    stars: template.mood === "night" ? 0.82 : template.id === "golden-plains" ? 0.14 : 0.4,
  };
}

function secondsLabel(seconds: number): string {
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
}

function sceneDurationLabel(spec: CinematicSceneSpec): string {
  return `${secondsLabel(cinematicSceneDurationSeconds(spec))} · ${spec.shots.length} shot${spec.shots.length === 1 ? "" : "s"}`;
}

function ClipStatus({ scene }: { scene: CinematicSceneView }) {
  const status = scene.clip.status;
  if (status === "queued" || status === "rendering") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/10 px-2.5 py-1 text-[11px] font-bold text-orange-700">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        {status === "queued"
          ? "Queued"
          : `Rendering${typeof scene.clip.progress === "number" ? ` ${Math.round(scene.clip.progress * 100)}%` : "…"}`}
      </span>
    );
  }
  if (status === "done") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-700">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> Clip ready
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-2.5 py-1 text-[11px] font-bold text-red-700">
        Render failed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-white/60 px-2.5 py-1 text-[11px] font-semibold text-muted">
      Not rendered
    </span>
  );
}

export function CinematicSceneStudio({
  initialScenes,
  templates,
  cameraPresets,
  qualityOptions,
  browserEnabled,
}: Props) {
  const first = initialScenes[0] ?? null;
  const [scenes, setScenes] = useState<CinematicSceneView[]>(initialScenes);
  const [selectedId, setSelectedId] = useState<string | null>(first?.id ?? null);
  const [draft, setDraft] = useState<CinematicSceneSpec | null>(first?.spec ?? null);
  const [renderQuality, setRenderQuality] = useState<CinematicQuality>(
    first?.spec.quality ?? "standard",
  );

  // Create form
  const [idea, setIdea] = useState("");
  const [projectName, setProjectName] = useState("");
  const [templateChoice, setTemplateChoice] = useState<"auto" | CinematicTemplateId>("auto");
  const [orientation, setOrientation] = useState<CinematicOrientation>("landscape");
  const [genQuality, setGenQuality] = useState<CinematicQuality>("standard");
  const [durationSeconds, setDurationSeconds] = useState(8);
  const [shotCount, setShotCount] = useState(1);
  const [referenceFile, setReferenceFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const referencePreview = useMemo(
    () => (referenceFile ? URL.createObjectURL(referenceFile) : null),
    [referenceFile],
  );

  // Feedback / async
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [preview, setPreview] = useState<{ url: string; html?: string; error?: string } | null>(
    null,
  );
  const [genPending, startGen] = useTransition();
  const [savePending, startSave] = useTransition();
  const [renderPending, startRender] = useTransition();
  const [sendPending, startSend] = useTransition();

  const selected = useMemo(
    () => scenes.find((scene) => scene.id === selectedId) ?? null,
    [scenes, selectedId],
  );

  useEffect(() => {
    if (!referencePreview) return;
    return () => URL.revokeObjectURL(referencePreview);
  }, [referencePreview]);

  const validation = useMemo(
    () =>
      draft
        ? safeParseCinematicSceneSpec(draft)
        : { ok: false as const, error: "No scene selected." },
    [draft],
  );
  const draftDuration = draft ? cinematicSceneDurationSeconds(draft) : 0;
  const warnings = draft ? cinematicQualityWarnings(draft) : {};
  const dirty = Boolean(
    selected && draft && JSON.stringify(selected.spec) !== JSON.stringify(draft),
  );
  const selectedTemplate = draft
    ? (templates.find((template) => template.id === draft.template) ?? null)
    : null;
  const activeClip =
    selected && (selected.clip.status === "queued" || selected.clip.status === "rendering");
  const pollStatus = selected?.clip.status;

  // Poll only while the selected scene has an active browser job.
  useEffect(() => {
    if (!selectedId || (pollStatus !== "queued" && pollStatus !== "rendering")) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const res = await refreshCinematicSceneAction(selectedId);
        if (cancelled) return;
        if (res.scene) {
          const next = res.scene;
          setScenes((prev) => prev.map((scene) => (scene.id === next.id ? next : scene)));
          if (next.clip.status === "queued" || next.clip.status === "rendering")
            timer = setTimeout(tick, 2500);
          return;
        }
      } catch {
        // transient poll failure; try again below
      }
      if (!cancelled) timer = setTimeout(tick, 3500);
    };
    timer = setTimeout(tick, 1200);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [selectedId, pollStatus]);

  const currentPreviewUrl = selected?.previewUrl ?? null;
  const previewHtml = preview && preview.url === currentPreviewUrl ? (preview.html ?? null) : null;
  const previewError =
    preview && preview.url === currentPreviewUrl ? (preview.error ?? null) : null;

  // Fetch the self-contained preview document and render it with srcDoc. The
  // app shell sets X-Frame-Options: DENY, so the preview is fetched like any
  // other same-origin resource instead of framed by URL; the HTML carries its
  // own locked-down CSP and runs in a sandboxed iframe (same as Quick Templates).
  useEffect(() => {
    if (!currentPreviewUrl) return;
    let cancelled = false;
    const controller = new AbortController();
    fetch(currentPreviewUrl, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        if (!res.ok)
          throw new Error(`Preview unavailable (${res.status}). Try saving or reloading.`);
        return res.text();
      })
      .then((html) => {
        if (!cancelled) setPreview({ url: currentPreviewUrl, html });
      })
      .catch((err: unknown) => {
        if (cancelled || (err instanceof DOMException && err.name === "AbortError")) return;
        setPreview({
          url: currentPreviewUrl,
          error: err instanceof Error ? err.message : "Preview unavailable.",
        });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentPreviewUrl, previewNonce]);

  function applyScene(
    view: CinematicSceneView,
    options: { syncDraft?: boolean; select?: boolean } = {},
  ) {
    setScenes((prev) => {
      const rest = prev.filter((scene) => scene.id !== view.id);
      return [view, ...rest];
    });
    if (options.select !== false) setSelectedId(view.id);
    if (options.syncDraft !== false) {
      setDraft(view.spec);
      setRenderQuality(view.spec.quality);
    }
  }

  function clearMessages() {
    setError(null);
    setNotice(null);
    setRunId(null);
  }

  function selectScene(scene: CinematicSceneView) {
    if (scene.id === selectedId) return;
    setSelectedId(scene.id);
    setDraft(scene.spec);
    setRenderQuality(scene.spec.quality);
    clearMessages();
  }

  function updateDraft(updater: (current: CinematicSceneSpec) => CinematicSceneSpec) {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setNotice(null);
  }

  function updateLook(key: NumericLookKey, value: number) {
    updateDraft((current) => ({ ...current, look: { ...current.look, [key]: value } }));
  }

  function updateShot(index: number, patch: Partial<CinematicShot>) {
    updateDraft((current) => ({
      ...current,
      shots: current.shots.map((shot, shotIndex) =>
        shotIndex === index ? { ...shot, ...patch } : shot,
      ),
    }));
  }

  function addShot() {
    if (!draft) return;
    if (draft.shots.length >= 4) return;
    if (draftDuration + 2 > 12) {
      setError(
        `The scene is already ${draftDuration}s. Shorten or remove a shot before adding another (max 12s total).`,
      );
      return;
    }
    const presets: CinematicCameraPresetId[] = [
      "push-in",
      "orbit",
      "drone-forward",
      "crane-up",
      "track-right",
    ];
    const next = presets[draft.shots.length % presets.length]!;
    updateDraft((current) => ({
      ...current,
      shots: [
        ...current.shots,
        { durationSeconds: 2, cameraPreset: next, cameraIntensity: 1, transition: "fade" },
      ],
    }));
    setError(null);
  }

  function removeShot(index: number) {
    if (!draft || draft.shots.length <= 1) return;
    const nextshots = draft.shots.filter((_, shotIndex) => shotIndex !== index);
    const nextTotal = nextshots.reduce((sum, shot) => sum + shot.durationSeconds, 0);
    if (nextTotal < 4) {
      setError("A cinematic scene must be at least 4 seconds long.");
      return;
    }
    updateDraft((current) => ({ ...current, shots: nextshots }));
    setError(null);
  }

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (genPending) return;
    if (!idea.trim() && !referenceFile) {
      setError("Describe the scene or upload a reference image first.");
      return;
    }
    if (referenceFile && referenceFile.size > 6 * 1024 * 1024) {
      setError("The reference image is too large. Upload a PNG, JPEG or WebP under 6 MB.");
      return;
    }
    setError(null);
    setNotice(null);
    setRunId(null);
    const formData = new FormData();
    formData.set("sceneIdea", idea);
    formData.set("name", projectName);
    formData.set("templateChoice", templateChoice);
    formData.set("orientation", orientation);
    formData.set("quality", genQuality);
    formData.set("durationSeconds", String(durationSeconds));
    formData.set("shotCount", String(shotCount));
    if (referenceFile) formData.set("reference", referenceFile);
    startGen(async () => {
      try {
        const res = await generateCinematicSceneAction(formData);
        if (!res.ok || !res.scene) {
          setError(res.error ?? "The scene could not be generated. Try again.");
          return;
        }
        const view = res.scene;
        applyScene(view);
        setIdea("");
        setProjectName("");
        setReferenceFile(null);
        if (fileInputRef.current) fileInputRef.current.value = "";
        setTemplateChoice("auto");
        setNotice(
          res.message ??
            "Cinematic scene generated. Preview it below, then adjust the look and camera.",
        );
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "The scene could not be generated. Try again.",
        );
      }
    });
  }

  async function handleSave() {
    if (!selected || !draft || savePending) return;
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    setError(null);
    setNotice(null);
    startSave(async () => {
      try {
        const res = await updateCinematicSceneAction({ sceneId: selected.id, spec: draft });
        if (!res.ok || !res.scene) {
          setError(res.error ?? "Could not save the changes.");
          return;
        }
        applyScene(res.scene, { syncDraft: true });
        setNotice(res.message ?? "Changes saved and preview refreshed.");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save the changes.");
      }
    });
  }

  async function handleRender() {
    if (!selected || !draft || renderPending) return;
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    if (warnings[renderQuality]) {
      setError(warnings[renderQuality] ?? "This quality cannot render the current duration.");
      return;
    }
    setError(null);
    setNotice(null);
    setRunId(null);
    startRender(async () => {
      try {
        const res = await renderCinematicSceneAction({
          sceneId: selected.id,
          spec: draft,
          quality: renderQuality,
        });
        if (!res.ok || !res.scene) {
          setError(res.error ?? "Could not queue the render.");
          return;
        }
        applyScene(res.scene, { syncDraft: true });
        setNotice(res.message ?? "Render queued.");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not queue the render.");
      }
    });
  }

  async function handleSendToProduction() {
    if (!selected || sendPending) return;
    if (selected.clip.status !== "done") {
      setError("Render the current version to a final clip first.");
      return;
    }
    setError(null);
    setNotice(null);
    setRunId(null);
    startSend(async () => {
      try {
        const res = await sendCinematicSceneToProductionAction(selected.id);
        if (!res.ok || !res.runId) {
          setError(res.error ?? "Could not send the scene to production.");
          return;
        }
        setRunId(res.runId);
        setNotice(res.message ?? "Sent to production.");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not send the scene to production.");
      }
    });
  }

  function refreshPreview() {
    if (!selected) return;
    setPreviewNonce((value) => value + 1);
  }

  const orientationLabel = draft
    ? draft.orientation === "portrait"
      ? "Portrait 9:16"
      : "Landscape 16:9"
    : "Landscape 16:9";
  const qualityOptionForRender =
    qualityOptions.find((option) => option.id === renderQuality) ?? null;

  return (
    <div className="flex flex-col gap-6">
      {!browserEnabled && (
        <div className="rounded-2xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-800">
          Browser rendering is not enabled on this deployment. Generation and live 3D preview work;
          final clip rendering needs
          <code className="mx-1 rounded bg-black/10 px-1">BROWSER_RENDER_ENABLED=true</code> and the
          browser-renderer worker running.
        </div>
      )}

      <div className="rounded-[26px] p-5 glass sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-[10px] font-bold tracking-[0.2em] text-orange-600 uppercase">
              Cinematic Scene Studio
            </p>
            <h2 className="mt-1.5 text-[22px] font-extrabold tracking-[-0.02em] text-foreground sm:text-[26px]">
              Reference image or idea → a real-time Three.js film scene
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Upload a reference image or describe a world. The AI Director analyses it through the
              API Hub, builds a structured scene plan and lights one of four reusable 3D
              environments — with camera presets, volumetric cloud sea, god rays, atmosphere and
              film post-processing. Preview live, tune the look and shots, then render on the
              existing browser worker for final assembly.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className={CHIP}>
              <Sparkles className="h-3 w-3" aria-hidden="true" /> Structured scene spec
            </span>
            <span className={CHIP}>
              <Film className="h-3 w-3" aria-hidden="true" /> 16:9 / 9:16
            </span>
            <span className={CHIP}>
              <Layers className="h-3 w-3" aria-hidden="true" /> Existing browser + FFmpeg pipeline
            </span>
          </div>
        </div>
      </div>

      {(error || notice) && (
        <div
          role="status"
          className={[
            "rounded-2xl border px-4 py-3 text-sm",
            error
              ? "border-red-400/40 bg-red-500/10 text-red-800"
              : "border-emerald-400/40 bg-emerald-500/10 text-emerald-900",
          ].join(" ")}
        >
          {error ?? notice}
          {runId && (
            <span className="mt-1 block">
              <Link
                href={`/productions/${runId}`}
                className="font-bold underline underline-offset-2"
              >
                Open production run {runId.slice(0, 8)} →
              </Link>
            </span>
          )}
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(340px,420px)_minmax(0,1fr)]">
        {/* ── Left column: create + scene list ───────────────────────── */}
        <div className="flex flex-col gap-6">
          <form onSubmit={handleGenerate} className="rounded-[24px] p-5 glass sm:p-6">
            <div className="mb-4 flex items-center gap-2">
              <span className="grid h-8 w-8 place-items-center rounded-full bg-orange-500/10 text-orange-700">
                <Wand2 className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <h3 className="text-sm font-extrabold tracking-[0.01em] text-foreground">
                  Create a cinematic scene
                </h3>
                <p className="text-xs text-muted">
                  AI-directed · structured spec · reusable 3D world
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-4">
              <div>
                <label htmlFor="cine-idea" className={LABEL}>
                  Scene idea or description
                </label>
                <textarea
                  id="cine-idea"
                  value={idea}
                  onChange={(event) => setIdea(event.target.value)}
                  rows={3}
                  maxLength={1800}
                  placeholder="A lone station above a moonlit sea of clouds, slow push-in, mysterious and quiet…"
                  className={`${FIELD} resize-y leading-relaxed`}
                />
                <p className="mt-1 text-[11px] text-subtle">
                  Optional when you upload a reference image; the vision model derives the idea from
                  it.
                </p>
              </div>

              <div>
                <span className={LABEL}>
                  Reference image{" "}
                  <span className="font-normal text-subtle">
                    (optional · PNG, JPEG or WebP, ≤ 6 MB)
                  </span>
                </span>
                <input
                  ref={fileInputRef}
                  id="cine-reference"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(event: ChangeEvent<HTMLInputElement>) =>
                    setReferenceFile(event.target.files?.[0] ?? null)
                  }
                  className="block w-full cursor-pointer rounded-[14px] border border-dashed border-border-strong bg-white/45 px-3.5 py-3 text-xs text-muted file:mr-3 file:rounded-full file:border-0 file:bg-foreground file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-white hover:border-orange-400/70"
                />
                {referencePreview && (
                  <div className="mt-2 flex items-center gap-3 rounded-[14px] border border-border bg-surface-raised p-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={referencePreview}
                      alt="Selected reference preview"
                      className="h-14 w-14 rounded-lg object-cover"
                    />
                    <div className="min-w-0 text-xs">
                      <p className="truncate font-semibold text-foreground">
                        {referenceFile?.name}
                      </p>
                      <p className="text-subtle">
                        Saved to the asset library and analysed by the vision model.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="cine-name" className={LABEL}>
                  Project name{" "}
                  <span className="font-normal text-subtle">
                    (optional — defaults to the AI title)
                  </span>
                </label>
                <input
                  id="cine-name"
                  value={projectName}
                  onChange={(event) => setProjectName(event.target.value)}
                  maxLength={120}
                  placeholder="e.g. Silent Harbor — Opening"
                  className={FIELD}
                />
              </div>

              <div>
                <span className={LABEL}>Template</span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setTemplateChoice("auto")}
                    aria-pressed={templateChoice === "auto"}
                    className={[
                      "flex flex-col gap-1.5 rounded-[16px] border p-3 text-left text-xs transition-all",
                      templateChoice === "auto"
                        ? "border-orange-500/60 bg-orange-500/10 shadow-[inset_0_0_0_1px_rgba(255,90,54,0.25)]"
                        : "border-border bg-white/40 hover:border-orange-400/50",
                    ].join(" ")}
                  >
                    <span className="flex items-center gap-1.5 font-bold text-foreground">
                      <Sparkles className="h-3.5 w-3.5 text-orange-600" aria-hidden="true" /> Auto —
                      AI chooses
                    </span>
                    <span className="leading-relaxed text-muted">
                      Picks the best fitting reusable world for your idea or reference.
                    </span>
                  </button>
                  {templates.map((template) => {
                    const active = templateChoice === template.id;
                    return (
                      <button
                        key={template.id}
                        type="button"
                        onClick={() => setTemplateChoice(template.id)}
                        aria-pressed={active}
                        className={[
                          "flex flex-col gap-1.5 rounded-[16px] border p-3 text-left text-xs transition-all",
                          active
                            ? "border-orange-500/60 bg-orange-500/10 shadow-[inset_0_0_0_1px_rgba(255,90,54,0.25)]"
                            : "border-border bg-white/40 hover:border-orange-400/50",
                        ].join(" ")}
                      >
                        <span className="flex items-center gap-2">
                          <span className="flex overflow-hidden rounded-full" aria-hidden="true">
                            {template.swatch.map((hex) => (
                              <span
                                key={hex}
                                className="h-2.5 w-3"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </span>
                          <span className="font-bold text-foreground">{template.name}</span>
                        </span>
                        <span className="leading-relaxed text-muted">{template.tagline}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className={LABEL}>Output orientation</span>
                  <div className="flex rounded-full border border-border bg-surface-raised p-0.5">
                    {CINEMATIC_ORIENTATIONS.map((value) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setOrientation(value)}
                        aria-pressed={orientation === value}
                        className={[
                          "flex-1 rounded-full px-2 py-1.5 text-[11px] font-bold transition-colors",
                          orientation === value
                            ? "bg-foreground text-white"
                            : "text-muted hover:text-foreground",
                        ].join(" ")}
                      >
                        {value === "landscape" ? "16:9" : "9:16"}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-subtle">
                    {CINEMATIC_ORIENTATION_LABELS[orientation]}
                  </p>
                </div>
                <div>
                  <label htmlFor="cine-shots" className={LABEL}>
                    Shots
                  </label>
                  <select
                    id="cine-shots"
                    value={shotCount}
                    onChange={(event) => setShotCount(Number(event.target.value))}
                    className={FIELD}
                  >
                    {[1, 2, 3, 4].map((count) => (
                      <option key={count} value={count}>
                        {count} shot{count === 1 ? "" : "s"}
                        {count === 1 ? " (single)" : " (sequence)"}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="cine-duration" className={LABEL}>
                    Total duration (seconds)
                  </label>
                  <input
                    id="cine-duration"
                    type="number"
                    min={4}
                    max={12}
                    step={1}
                    value={durationSeconds}
                    onChange={(event) =>
                      setDurationSeconds(
                        Math.max(4, Math.min(12, Math.round(Number(event.target.value) || 8))),
                      )
                    }
                    className={FIELD}
                  />
                  <p className="mt-1 text-[11px] text-subtle">
                    4–12s total. Shot durations are planned to sum exactly.
                  </p>
                </div>
                <div>
                  <label htmlFor="cine-gen-quality" className={LABEL}>
                    Initial quality
                  </label>
                  <select
                    id="cine-gen-quality"
                    value={genQuality}
                    onChange={(event) => setGenQuality(event.target.value as CinematicQuality)}
                    className={FIELD}
                  >
                    {qualityOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label} · {option.fps} fps
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11px] text-subtle">
                    Render quality can be changed later.
                  </p>
                </div>
              </div>

              <button
                type="submit"
                disabled={genPending}
                className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-full bg-foreground px-5 py-3 text-sm font-extrabold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {genPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                )}
                {genPending ? "Directing your scene…" : "Generate cinematic scene"}
              </button>
              <p className="text-center text-[11px] leading-relaxed text-subtle">
                Uses your existing API Hub vision + chat models. No new subscription. Generation can
                take 20–60 seconds.
              </p>
            </div>
          </form>

          <section className="rounded-[24px] p-5 glass sm:p-6">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-foreground">Your cinematic scenes</h3>
              <span className="text-[11px] font-semibold text-subtle">{scenes.length} saved</span>
            </div>
            {scenes.length === 0 ? (
              <div className="rounded-[16px] border border-dashed border-border bg-white/35 px-4 py-6 text-center text-xs leading-relaxed text-muted">
                No scenes yet. Describe an idea or attach a reference image to generate your first
                cinematic 3D scene.
              </div>
            ) : (
              <ul className="flex max-h-[420px] flex-col gap-2 overflow-y-auto pr-1">
                {scenes.map((scene) => {
                  const active = scene.id === selectedId;
                  const total = cinematicSceneDurationSeconds(scene.spec);
                  const tpl = templates.find((template) => template.id === scene.spec.template);
                  return (
                    <li key={scene.id}>
                      <button
                        type="button"
                        onClick={() => selectScene(scene)}
                        className={[
                          "flex w-full items-stretch gap-3 rounded-[16px] border p-2.5 text-left transition-all",
                          active
                            ? "border-orange-500/60 bg-orange-500/10 shadow-[inset_0_0_0_1px_rgba(255,90,54,0.2)]"
                            : "border-border bg-white/40 hover:border-orange-400/40",
                        ].join(" ")}
                      >
                        <span
                          aria-hidden="true"
                          className="h-auto w-11 flex-shrink-0 rounded-xl"
                          style={{
                            background: `linear-gradient(160deg, ${(tpl?.swatch ?? ["#0b1730", "#324a78", "#ffb27a"]).join(", ")})`,
                          }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-bold text-foreground">
                              {scene.name}
                            </span>
                            <ClipStatus scene={scene} />
                          </span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                            <span>{scene.templateName.replace(/([a-z])([A-Z])/g, "$1 $2")}</span>
                            <span aria-hidden="true">·</span>
                            <span>{secondsLabel(total)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{scene.spec.orientation === "portrait" ? "9:16" : "16:9"}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {scene.spec.shots.length} shot
                              {scene.spec.shots.length === 1 ? "" : "s"}
                            </span>
                          </span>
                          <span className="mt-0.5 block text-[10px] text-subtle">
                            Updated {formatRelativeTime(scene.updatedAt).toLowerCase()}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* ── Right column: selected scene workspace ─────────────────── */}
        <div className="flex min-w-0 flex-col gap-6">
          {!selected || !draft ? (
            <section className="flex min-h-[420px] flex-col items-center justify-center rounded-[24px] border border-dashed border-border-strong bg-white/35 p-8 text-center glass">
              <span className="grid h-14 w-14 place-items-center rounded-full bg-orange-500/10 text-orange-700">
                <Film className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="mt-3 text-lg font-extrabold text-foreground">Your scene workspace</h3>
              <p className="mt-1 max-w-md text-sm leading-relaxed text-muted">
                Start with a reference image or a scene idea on the left. The generated scene
                appears here with a live 3D preview, camera and look controls, and final clip
                rendering.
              </p>
            </section>
          ) : (
            <>
              <section className="rounded-[24px] p-5 glass sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold tracking-[0.18em] text-orange-600 uppercase">
                      Now editing · version {selected.versionNumber}
                    </p>
                    <h3 className="mt-1 truncate text-[21px] font-extrabold tracking-[-0.02em] text-foreground">
                      {selected.name}
                    </h3>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <ClipStatus scene={selected} />
                      <span className={CHIP}>{selected.templateName}</span>
                      <span className={CHIP}>{orientationLabel}</span>
                      <span className={CHIP}>{sceneDurationLabel(draft)}</span>
                      {selected.generation && (
                        <span
                          className={CHIP}
                          title={`${selected.generation.provider} / ${selected.generation.model}`}
                        >
                          <Sparkles className="h-3 w-3" aria-hidden="true" />{" "}
                          {selected.generation.model}
                        </span>
                      )}
                    </div>
                  </div>
                  {dirty && (
                    <span className="rounded-full border border-amber-400/50 bg-amber-400/10 px-3 py-1 text-[11px] font-bold text-amber-800">
                      Unsaved changes
                    </span>
                  )}
                </div>

                {selected.reference && (
                  <div className="mt-4 flex flex-wrap items-center gap-3 rounded-[16px] border border-border bg-white/40 p-2.5">
                    {selected.reference.url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={selected.reference.url}
                        alt={`Reference: ${selected.reference.name}`}
                        className="h-14 w-14 rounded-xl object-cover"
                      />
                    ) : (
                      <span className="grid h-14 w-14 place-items-center rounded-xl bg-surface-raised text-muted">
                        <ImageIcon className="h-5 w-5" aria-hidden="true" />
                      </span>
                    )}
                    <div className="min-w-0 flex-1 text-xs">
                      <p className="font-bold text-foreground">
                        Reference image · {selected.reference.name}
                      </p>
                      <p className="mt-0.5 line-clamp-2 text-muted">
                        {selected.reference.analysis
                          ? `${selected.reference.analysis.environment} ${selected.reference.analysis.lighting}`
                          : "Reference stored in the asset library."}
                      </p>
                      {selected.reference.analysisModel && (
                        <p className="mt-0.5 text-[10px] text-subtle">
                          Interpreted by {selected.reference.analysisModel}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div className="mt-4">
                  <div className="mb-2 flex items-center justify-between">
                    <h4 className="text-[11px] font-bold tracking-[0.16em] text-muted uppercase">
                      Live 3D preview
                    </h4>
                    <button
                      type="button"
                      onClick={refreshPreview}
                      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold text-muted transition-colors hover:bg-white/60 hover:text-foreground"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" /> Reload preview
                    </button>
                  </div>
                  <div
                    className={[
                      "relative mx-auto overflow-hidden rounded-[20px] border border-white/60 bg-[#05070d] shadow-[inset_0_2px_12px_rgba(0,0,0,0.5)]",
                      draft.orientation === "portrait" ? "w-full max-w-[280px]" : "w-full",
                    ].join(" ")}
                    style={{ aspectRatio: draft.orientation === "portrait" ? "9 / 16" : "16 / 9" }}
                  >
                    {previewHtml ? (
                      <iframe
                        key={`${selected.previewUrl}:${previewNonce}`}
                        srcDoc={previewHtml}
                        title="Cinematic scene live preview"
                        sandbox="allow-scripts"
                        className="absolute inset-0 h-full w-full"
                      />
                    ) : (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-xs text-white/75">
                        {previewError ? (
                          <>
                            <span className="font-bold text-red-300">
                              The preview could not load.
                            </span>
                            <span>{previewError}</span>
                            <button
                              type="button"
                              onClick={refreshPreview}
                              className="mt-1 rounded-full border border-white/30 px-3 py-1 text-[11px] font-bold text-white hover:bg-white/10"
                            >
                              Try again
                            </button>
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-2">
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Building
                            the live 3D preview…
                          </span>
                        )}
                      </div>
                    )}
                    <span className="pointer-events-none absolute top-3 left-3 rounded-full bg-black/55 px-2.5 py-1 text-[10px] font-bold tracking-[0.14em] text-white/85 uppercase backdrop-blur">
                      Live · low-res look pass
                    </span>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-subtle">
                    The iframe runs the same self-contained Three.js scene at preview resolution
                    using the existing Browser Studio runtime. Save or render to refresh it with
                    your edits. Final clips render at the selected quality below.
                  </p>
                </div>
              </section>

              {/* Render / output card */}
              <section className="rounded-[24px] p-5 glass sm:p-6">
                <div className="mb-3 flex items-center gap-2">
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-orange-500/10 text-orange-700">
                    <Film className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <h3 className="text-sm font-extrabold text-foreground">
                      Render, preview and send to production
                    </h3>
                    <p className="text-xs text-muted">
                      Uses the existing browser renderer worker and FFmpeg pipeline.
                    </p>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-3">
                  {qualityOptions.map((option) => {
                    const active = renderQuality === option.id;
                    const dims =
                      draft.orientation === "portrait" ? option.portrait : option.landscape;
                    const warn = warnings[option.id];
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => {
                          setRenderQuality(option.id);
                          updateDraft((current) => ({ ...current, quality: option.id }));
                        }}
                        aria-pressed={active}
                        className={[
                          "rounded-[16px] border p-3 text-left transition-all",
                          active
                            ? "border-orange-500/60 bg-orange-500/10"
                            : "border-border bg-white/40 hover:border-orange-400/40",
                          warn && !active ? "opacity-70" : "",
                        ].join(" ")}
                      >
                        <span className="flex items-center justify-between">
                          <span className="text-sm font-extrabold text-foreground">
                            {option.label}
                          </span>
                          <span className="text-[10px] font-bold text-subtle">
                            {dims.width}×{dims.height} · {option.fps} fps
                          </span>
                        </span>
                        <span className="mt-1 block text-[11px] leading-relaxed text-muted">
                          {option.description}
                        </span>
                        <span className="mt-1 block text-[10px] font-semibold text-subtle">
                          Up to {option.maxDurationSeconds}s per clip
                        </span>
                      </button>
                    );
                  })}
                </div>
                {qualityOptionForRender && (
                  <p className="mt-2 text-[11px] leading-relaxed text-subtle">
                    {draftDuration}s at {qualityOptionForRender.label} →{" "}
                    {Math.round(draftDuration * qualityOptionForRender.fps)} frames,{" "}
                    {qualityOptionForRender.id === "cinematic" ? "1.5× supersampled, " : ""}
                    {qualityOptionForRender.id === "preview"
                      ? "low-resolution fast pass"
                      : qualityOptionForRender.id === "cinematic"
                        ? "heavier film/atmosphere effects"
                        : "full 1080p cinematic look"}
                    .
                    {renderQuality !== "preview" && draftDuration >= 8
                      ? " Renders can take several minutes on the shared CPU worker."
                      : ""}
                  </p>
                )}
                {warnings[renderQuality] && (
                  <p className="mt-2 rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-800">
                    {warnings[renderQuality]}
                  </p>
                )}
                {!validation.ok && (
                  <p className="mt-2 rounded-xl border border-red-400/40 bg-red-500/10 px-3 py-2 text-xs text-red-800">
                    {validation.error}
                  </p>
                )}

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    onClick={handleRender}
                    disabled={
                      !validation.ok ||
                      renderPending ||
                      genPending ||
                      activeClip ||
                      Boolean(warnings[renderQuality])
                    }
                    className="gap-2"
                  >
                    {renderPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Play className="h-4 w-4" aria-hidden="true" />
                    )}
                    {renderPending
                      ? "Queuing…"
                      : activeClip
                        ? "Rendering…"
                        : `Render ${renderQuality} clip`}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleSave}
                    disabled={
                      !validation.ok || savePending || genPending || renderPending || !dirty
                    }
                    className="gap-2"
                  >
                    {savePending ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    )}
                    {savePending ? "Saving…" : dirty ? "Save changes & refresh preview" : "Saved"}
                  </Button>
                  <span className="text-[11px] text-subtle">
                    Rendering saves your current edits automatically.
                  </span>
                </div>

                {activeClip && (
                  <div className="mt-4 rounded-[16px] border border-orange-400/30 bg-orange-500/[0.06] p-3">
                    <div className="flex items-center justify-between text-xs font-bold text-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <Loader2
                          className="h-3.5 w-3.5 animate-spin text-orange-600"
                          aria-hidden="true"
                        />{" "}
                        Rendering on the browser worker
                      </span>
                      <span className="text-muted tabular-nums">
                        {typeof selected.clip.progress === "number"
                          ? `${Math.round(selected.clip.progress * 100)}%`
                          : "queued"}
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/60">
                      <div
                        className="h-full rounded-full bg-orange-500 transition-all"
                        style={{
                          width: `${Math.max(3, Math.min(100, Math.round((selected.clip.progress ?? 0) * 100)))}%`,
                        }}
                      />
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-muted">
                      {selected.clip.quality
                        ? `${selected.clip.quality[0]!.toUpperCase()}${selected.clip.quality.slice(1)} quality · `
                        : ""}
                      You can keep editing; the preview and editor stay usable. The clip appears
                      here when the job completes. Keep this page open to see it live.
                    </p>
                  </div>
                )}

                {selected.clip.status === "failed" && (
                  <div className="mt-4 rounded-[16px] border border-red-400/40 bg-red-500/10 p-3 text-xs leading-relaxed text-red-800">
                    <p className="font-bold">The render failed.</p>
                    <p className="mt-1">
                      {selected.clip.error ??
                        "The browser worker reported an error without details."}
                    </p>
                    <p className="mt-1 text-[11px]">
                      Check that the browser-renderer worker is running, then try the render again.
                    </p>
                  </div>
                )}

                {selected.clip.status === "done" && selected.clip.url && (
                  <div className="mt-4">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-bold text-foreground">
                        Rendered clip ready{" "}
                        {selected.clip.quality ? `· ${selected.clip.quality} quality` : ""}
                      </p>
                      <a
                        href={selected.clip.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-[11px] font-bold text-orange-700 underline underline-offset-2"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" /> Open / download MP4
                      </a>
                    </div>
                    <div
                      className={[
                        "mx-auto overflow-hidden rounded-[18px] border border-white/60 bg-black shadow-[0_18px_30px_-24px_rgba(0,0,0,0.6)]",
                        draft.orientation === "portrait" ? "w-full max-w-[280px]" : "w-full",
                      ].join(" ")}
                      style={{
                        aspectRatio: draft.orientation === "portrait" ? "9 / 16" : "16 / 9",
                      }}
                    >
                      <video
                        src={selected.clip.url}
                        controls
                        playsInline
                        className="h-full w-full object-contain"
                      />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[16px] border border-border bg-white/40 p-3">
                      <div className="min-w-0 text-[11px] leading-relaxed text-muted">
                        <p className="font-bold text-foreground">
                          Add narration, music, subtitles and final mix
                        </p>
                        <p className="mt-0.5">
                          Sends this rendered version to Autopilot as scene 1 of a new production
                          run. The AI Director plans narration, a second scene, music, subtitles and
                          the FFmpeg final render.{" "}
                          {dirty
                            ? "Save or render your current edits first so the clip matches what you see."
                            : "This uses the existing production workflow — nothing is published automatically."}
                        </p>
                      </div>
                      <Button
                        type="button"
                        onClick={handleSendToProduction}
                        disabled={sendPending || dirty || selected.clip.status !== "done"}
                        className="gap-2"
                      >
                        {sendPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <Send className="h-4 w-4" aria-hidden="true" />
                        )}
                        {sendPending ? "Sending…" : "Send to production"}
                      </Button>
                    </div>
                  </div>
                )}
              </section>

              {/* Editor cards */}
              <section className="rounded-[24px] p-5 glass sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold text-foreground">Scene & camera</h3>
                    <p className="text-xs text-muted">
                      Tune the copy, reusable environment and validated camera moves. Changes are
                      versioned.
                    </p>
                  </div>
                  <span className="text-[11px] font-semibold text-subtle">
                    Version {selected.versionNumber} · {selected.source}
                  </span>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="cine-title-edit" className={LABEL}>
                      Title
                    </label>
                    <input
                      id="cine-title-edit"
                      value={draft.title}
                      maxLength={80}
                      onChange={(event) =>
                        updateDraft((current) => ({ ...current, title: event.target.value }))
                      }
                      className={FIELD}
                    />
                    <p className="mt-1 text-[11px] text-subtle">
                      Shown as the cinematic title overlay. {80 - draft.title.length} characters
                      left.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="cine-sub-edit" className={LABEL}>
                      Subtitle
                    </label>
                    <input
                      id="cine-sub-edit"
                      value={draft.subtitle}
                      maxLength={140}
                      onChange={(event) =>
                        updateDraft((current) => ({ ...current, subtitle: event.target.value }))
                      }
                      className={FIELD}
                    />
                    <p className="mt-1 text-[11px] text-subtle">
                      Optional supporting line under the title.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="cine-kicker-edit" className={LABEL}>
                      Kicker / overline
                    </label>
                    <input
                      id="cine-kicker-edit"
                      value={draft.kicker}
                      maxLength={40}
                      onChange={(event) =>
                        updateDraft((current) => ({ ...current, kicker: event.target.value }))
                      }
                      className={FIELD}
                    />
                  </div>
                  <div>
                    <span className={LABEL}>Environment template</span>
                    <div className="flex gap-2">
                      <select
                        value={draft.template}
                        onChange={(event) =>
                          updateDraft((current) => ({
                            ...current,
                            template: event.target.value as CinematicTemplateId,
                          }))
                        }
                        className={FIELD}
                        aria-label="Scene template"
                      >
                        {templates.map((template) => (
                          <option key={template.id} value={template.id}>
                            {template.name} — {template.tagline}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          if (!selectedTemplate) return;
                          updateDraft((current) => ({
                            ...current,
                            look: { ...current.look, ...lookForTemplate(selectedTemplate) },
                          }));
                        }}
                        className="flex-shrink-0 rounded-[14px] border border-border bg-white/50 px-3 text-[11px] font-bold text-muted transition-colors hover:text-foreground"
                        title="Reset mood, accent and star brightness to this template's defaults"
                      >
                        Reset look
                      </button>
                    </div>
                    {selectedTemplate && (
                      <p className="mt-1 text-[11px] leading-relaxed text-subtle">
                        {selectedTemplate.description}
                      </p>
                    )}
                  </div>
                  <div>
                    <span className={LABEL}>Orientation</span>
                    <div className="flex rounded-full border border-border bg-surface-raised p-0.5">
                      {CINEMATIC_ORIENTATIONS.map((value) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() =>
                            updateDraft((current) => ({ ...current, orientation: value }))
                          }
                          aria-pressed={draft.orientation === value}
                          className={[
                            "flex-1 rounded-full px-3 py-1.5 text-[11px] font-bold transition-colors",
                            draft.orientation === value
                              ? "bg-foreground text-white"
                              : "text-muted hover:text-foreground",
                          ].join(" ")}
                        >
                          {CINEMATIC_ORIENTATION_LABELS[value]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className={LABEL}>Mood</span>
                    <select
                      value={draft.look.mood}
                      onChange={(event) =>
                        updateDraft((current) => ({
                          ...current,
                          look: {
                            ...current.look,
                            mood: event.target.value as CinematicLook["mood"],
                          },
                        }))
                      }
                      className={FIELD}
                      aria-label="Lighting mood"
                    >
                      {CINEMATIC_MOODS.map((mood) => (
                        <option key={mood} value={mood}>
                          {CINEMATIC_MOOD_LABELS[mood]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <span className={LABEL}>Accent light colour</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={draft.look.accentColor}
                        onChange={(event) =>
                          updateDraft((current) => ({
                            ...current,
                            look: { ...current.look, accentColor: event.target.value },
                          }))
                        }
                        className="h-10 w-14 cursor-pointer rounded-[12px] border border-border bg-white/60 p-1"
                        aria-label="Accent light colour"
                      />
                      <code className="rounded-lg bg-white/60 px-2 py-1 text-xs text-muted">
                        {draft.look.accentColor}
                      </code>
                      <span className="text-[11px] text-subtle">
                        Practical lights, portal / engine glow and film tint.
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-5 grid gap-4 lg:grid-cols-3">
                  {(["light", "air", "film"] as const).map((group) => (
                    <div
                      key={group}
                      className="rounded-[16px] border border-border bg-white/40 p-3.5"
                    >
                      <p className="mb-2 text-[10px] font-bold tracking-[0.16em] text-subtle uppercase">
                        {group === "light"
                          ? "Lighting & grade"
                          : group === "air"
                            ? "Atmosphere"
                            : "Film finish"}
                      </p>
                      <div className="flex flex-col gap-3">
                        {LOOK_SLIDERS.filter((slider) => slider.group === group).map((slider) => (
                          <label key={slider.key} className="block">
                            <span className="mb-1 flex items-center justify-between text-[11px] font-semibold text-foreground/80">
                              <span>{slider.label}</span>
                              <span className="text-muted tabular-nums">
                                {draft.look[slider.key].toFixed(2)}
                              </span>
                            </span>
                            <input
                              type="range"
                              min={slider.min}
                              max={slider.max}
                              step={slider.step}
                              value={draft.look[slider.key]}
                              onChange={(event) =>
                                updateLook(slider.key, Number(event.target.value))
                              }
                              className="h-1.5 w-full cursor-pointer accent-orange-500"
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-[24px] p-5 glass sm:p-6">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold text-foreground">
                      Shots & camera movement
                    </h3>
                    <p className="text-xs text-muted">
                      Cut between validated camera presets or a keyframed path. Total{" "}
                      {secondsLabel(draftDuration)} (4–12s).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addShot}
                    disabled={draft.shots.length >= 4 || draftDuration + 2 > 12}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border bg-white/50 px-3 py-1.5 text-[11px] font-bold text-foreground transition-colors hover:border-orange-400/60 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add shot
                  </button>
                </div>
                <div className="flex flex-col gap-3">
                  {draft.shots.map((shot, index) => (
                    <div
                      key={index}
                      className="rounded-[18px] border border-border bg-white/40 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-xs font-extrabold text-foreground">
                          <span className="grid h-6 w-6 place-items-center rounded-full bg-foreground text-[11px] text-white">
                            {index + 1}
                          </span>
                          Shot {index + 1}
                          {index === 0 ? (
                            <span className="font-normal text-subtle">· opening</span>
                          ) : shot.transition === "cut" ? (
                            <span className="font-normal text-subtle">· hard cut in</span>
                          ) : (
                            <span className="font-normal text-subtle">· fade in</span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeShot(index)}
                          disabled={draft.shots.length <= 1}
                          className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold text-muted transition-colors hover:bg-red-500/10 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-30"
                          aria-label={`Remove shot ${index + 1}`}
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" /> Remove
                        </button>
                      </div>
                      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <div>
                          <label htmlFor={`shot-dur-${index}`} className={LABEL}>
                            Duration (seconds)
                          </label>
                          <input
                            id={`shot-dur-${index}`}
                            type="number"
                            min={2}
                            max={10}
                            step={1}
                            value={shot.durationSeconds}
                            onChange={(event) =>
                              updateShot(index, {
                                durationSeconds: Math.max(
                                  2,
                                  Math.min(10, Math.round(Number(event.target.value) || 2)),
                                ),
                              })
                            }
                            className={FIELD}
                          />
                        </div>
                        <div>
                          <label htmlFor={`shot-preset-${index}`} className={LABEL}>
                            Camera movement
                          </label>
                          <select
                            id={`shot-preset-${index}`}
                            value={shot.cameraPreset}
                            disabled={Boolean(shot.keyframes)}
                            onChange={(event) =>
                              updateShot(index, {
                                cameraPreset: event.target.value as CinematicCameraPresetId,
                                keyframes: undefined,
                              })
                            }
                            className={`${FIELD} disabled:cursor-not-allowed disabled:opacity-50`}
                          >
                            {cameraPresets.map((preset) => (
                              <option key={preset.id} value={preset.id}>
                                {preset.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label htmlFor={`shot-intensity-${index}`} className={LABEL}>
                            Move intensity{" "}
                            <span className="font-normal text-subtle">
                              {shot.cameraIntensity.toFixed(2)}
                            </span>
                          </label>
                          <input
                            id={`shot-intensity-${index}`}
                            type="range"
                            min={0.4}
                            max={1.6}
                            step={0.05}
                            value={shot.cameraIntensity}
                            disabled={Boolean(shot.keyframes)}
                            onChange={(event) =>
                              updateShot(index, { cameraIntensity: Number(event.target.value) })
                            }
                            className="mt-2 h-1.5 w-full cursor-pointer accent-orange-500 disabled:cursor-not-allowed disabled:opacity-40"
                          />
                        </div>
                        <div>
                          <label htmlFor={`shot-fov-${index}`} className={LABEL}>
                            FOV <span className="font-normal text-subtle">(optional)</span>
                          </label>
                          <input
                            id={`shot-fov-${index}`}
                            type="number"
                            min={24}
                            max={65}
                            step={1}
                            placeholder="Auto"
                            value={shot.fov ?? ""}
                            onChange={(event) => {
                              const raw = event.target.value.trim();
                              if (!raw) {
                                const next = { ...shot };
                                delete next.fov;
                                updateDraft((current) => ({
                                  ...current,
                                  shots: current.shots.map((item, itemIndex) =>
                                    itemIndex === index ? next : item,
                                  ),
                                }));
                              } else {
                                updateShot(index, {
                                  fov: Math.max(24, Math.min(65, Math.round(Number(raw) || 38))),
                                });
                              }
                            }}
                            className={FIELD}
                          />
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-[11px] text-muted">
                          {cameraPresets.find((preset) => preset.id === shot.cameraPreset)
                            ?.description ?? ""}
                          {shot.keyframes && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/10 px-2 py-0.5 text-[10px] font-bold text-orange-700">
                              <Camera className="h-3 w-3" aria-hidden="true" /> Custom keyframe path
                              · {shot.keyframes.length} keys
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {shot.keyframes && (
                            <button
                              type="button"
                              onClick={() => updateShot(index, { keyframes: undefined })}
                              className="rounded-full border border-border bg-white/50 px-2.5 py-1 text-[10px] font-bold text-muted hover:text-foreground"
                            >
                              Use preset instead
                            </button>
                          )}
                          {index > 0 && (
                            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                              Incoming transition
                              <select
                                value={shot.transition}
                                onChange={(event) =>
                                  updateShot(index, {
                                    transition: event.target.value as "fade" | "cut",
                                  })
                                }
                                className="rounded-full border border-border bg-white/60 px-2 py-1 text-[11px] font-semibold text-foreground"
                              >
                                <option value="fade">Fade through black</option>
                                <option value="cut">Hard cut</option>
                              </select>
                            </label>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border/70 pt-4">
                  <Button
                    type="button"
                    onClick={handleSave}
                    disabled={
                      !validation.ok || savePending || !dirty || genPending || renderPending
                    }
                    className="gap-2"
                  >
                    {savePending ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    )}
                    {savePending ? "Saving…" : "Save changes & refresh preview"}
                  </Button>
                  <span className="text-[11px] leading-relaxed text-subtle">
                    Saved as a new immutable version — older renders stay available in version
                    history. Total {secondsLabel(draftDuration)}; four shots maximum; 2–10s per
                    shot; 4–12s total.
                  </span>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
