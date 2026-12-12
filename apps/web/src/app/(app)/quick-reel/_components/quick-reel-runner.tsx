"use client";

import { PLATFORM_IDS, PLATFORM_PRESETS } from "@imagineer/director";
import { Check, Loader2, Sparkles } from "lucide-react";
import { useState, type FormEvent } from "react";
import { AnimatedText } from "@/components/motion/animated-text";
import { SlidingNumber } from "@/components/motion/sliding-number";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { advanceQuickReelAction, quickReelStatusAction, startQuickReelAction } from "../actions";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Retries transient network failures; stages are idempotent server-side. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      await sleep(1200 * (attempt + 1));
    }
  }
  throw last;
}

const STAGES = [
  { key: "concepts", label: "Concepts & hooks", progress: 0.12 },
  { key: "storyboard", label: "Storyboard & pacing", progress: 0.3 },
  { key: "approve", label: "Building the composition", progress: 0.45 },
  { key: "narration", label: "Generating voiceover", progress: 0.62 },
  { key: "images", label: "Creating scene visuals", progress: 0.8 },
  { key: "connector", label: "Connector scene visuals", progress: 0.8 },
  { key: "render", label: "Rendering MP4", progress: 0.95 },
] as const;

type Phase = "idle" | "running" | "done" | "error";

interface ProgressData {
  done?: number;
  remaining?: number;
  total?: number;
  skipped?: boolean;
  pending?: boolean;
  jobStatus?: string;
  failed?: number;
}

function count(data: unknown): ProgressData {
  return (data ?? {}) as ProgressData;
}

export function QuickReelRunner({
  voices,
  skills,
  connectors,
}: {
  voices: { value: string; label: string }[];
  skills: { id: string; name: string; kind: string }[];
  connectors: { value: string; label: string }[];
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [active, setActive] = useState<string>("");
  const [progress, setProgress] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    id?: string;
    compositionId?: string | null;
    projectId?: string | null;
    downloadUrl?: string | null;
  }>({});
  const [platform, setPlatform] = useState<string>("tiktok");
  const [visualSource, setVisualSource] = useState<string>("ai");
  const [connectorChoice, setConnectorChoice] = useState<string>(connectors[0]?.value ?? "");
  const [connectorMode, setConnectorMode] = useState(false);
  const stages = connectorMode
    ? STAGES.filter((stage) => stage.key !== "images")
    : STAGES.filter((stage) => stage.key !== "connector");
  const preset =
    PLATFORM_PRESETS[platform as keyof typeof PLATFORM_PRESETS] ?? PLATFORM_PRESETS.tiktok;

  const addLog = (line: string) => setLog((prev) => [line, ...prev].slice(0, 8));

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const includeImages = form.get("includeImages") === "on";
    const visual = String(form.get("visualSource") ?? "ai");
    const connectorRaw = visual === "connector" ? String(form.get("connector") ?? "") : "";
    let connector: { id: string; tool: string; args?: Record<string, unknown> } | undefined;
    if (connectorRaw) {
      const [connectorId, toolName] = connectorRaw.split("|");
      if (connectorId && toolName) {
        const template = String(form.get("connectorArgs") ?? "").trim();
        let args: Record<string, unknown> | undefined;
        if (template) {
          try {
            const parsed = JSON.parse(template);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              throw new Error("not an object");
            }
            args = parsed as Record<string, unknown>;
          } catch {
            setError("Connector arguments must be a JSON object.");
            setPhase("error");
            return;
          }
        }
        connector = { id: connectorId, tool: toolName, ...(args ? { args } : {}) };
      }
    }
    const useConnector = Boolean(connector);
    setConnectorMode(useConnector);

    const voiceRaw = String(form.get("voice") ?? "");
    let voice:
      { connectionId: string; voiceId: string; voiceName: string; modelId?: string } | undefined;
    if (voiceRaw) {
      const [connectionId, voiceId, voiceName, modelId] = voiceRaw.split("|");
      if (connectionId && voiceId) {
        voice = {
          connectionId,
          voiceId,
          voiceName: voiceName || voiceId,
          modelId: modelId || undefined,
        };
      }
    }
    const skillId = String(form.get("skill") ?? "") || undefined;

    setPhase("running");
    setError(null);
    setLog([]);
    setProgress(0.02);
    setResult({});

    const start = await withRetry(() =>
      startQuickReelAction({
        idea: String(form.get("idea") ?? ""),
        platform: String(form.get("platform") ?? "tiktok"),
        durationSeconds: String(form.get("duration") ?? "20"),
        tone: String(form.get("tone") ?? ""),
        audience: String(form.get("audience") ?? ""),
        includeImages: includeImages && !useConnector,
        useSkills: form.get("useSkills") === "on",
        ...(voice ? { voice } : {}),
        ...(skillId ? { skillId } : {}),
        ...(connector ? { connector } : {}),
      }),
    );
    if (!start.ok || !start.id) {
      setError(start.error ?? "Could not start the reel.");
      setPhase("error");
      return;
    }
    const id = start.id;
    setResult({ id });

    const step = async (stage: (typeof STAGES)[number]["key"], label: string) => {
      setActive(label);
      addLog(`${label}…`);
      setProgress((p) => Math.max(p, STAGES.find((s) => s.key === stage)!.progress - 0.05));
      const response = await withRetry(() => advanceQuickReelAction({ id, stage }));
      if (!response.ok) throw new Error(response.error ?? `${label} failed.`);
      setProgress(STAGES.find((s) => s.key === stage)!.progress);
      return count(response.data);
    };

    try {
      await step("concepts", "Writing concepts & hooks");
      await step("storyboard", "Directing the storyboard");

      // Assign voices is part of the storyboard step; surface the cast.
      await step("approve", "Building the composition");

      // Narration: a bounded number of rounds of 2 lines each.
      for (let round = 0; round < 8; round++) {
        const data = await step("narration", "Generating voiceover");
        if ((data.remaining ?? 0) === 0) break;
        if ((data.done ?? 0) === 0) {
          addLog("Some lines couldn't be voiced — continuing without them.");
          break;
        }
      }

      if (useConnector) {
        for (let round = 0; round < 80; round++) {
          const data = await step("connector", "Connector scene visuals");
          if ((data.remaining ?? 0) === 0) break;
          if ((data.failed ?? 0) > 0) addLog("A connector visual was skipped — continuing.");
          if (data.pending) {
            addLog(`Connector ${data.jobStatus ?? "running"}…`);
            await sleep(2500);
          } else {
            await sleep(350);
          }
        }
      } else if (includeImages) {
        for (let round = 0; round < 10; round++) {
          const data = await step("images", "Creating scene visuals");
          if ((data.remaining ?? 0) === 0) break;
          if ((data.done ?? 0) === 0) {
            addLog("Image generation stopped early — continuing.");
            break;
          }
        }
      }

      await step("render", "Queuing the render");

      setActive("Rendering MP4");
      addLog("Waiting for the render worker…");
      for (let poll = 0; poll < 150; poll++) {
        const status = await withRetry(() => quickReelStatusAction(id));
        if (!status.ok) throw new Error(status.error ?? "Could not read the reel status.");
        if (status.render) {
          addLog(`Render ${status.render.status} · ${Math.round(status.render.progress * 100)}%`);
        }
        if (status.status === "ready") {
          setProgress(1);
          setResult({
            id,
            compositionId: status.compositionId ?? null,
            projectId: status.projectId ?? null,
            downloadUrl: status.downloadUrl ?? null,
          });
          addLog("Reel ready.");
          setPhase("done");
          return;
        }
        if (status.status === "failed") throw new Error(status.error ?? "The render failed.");
        await sleep(3000);
      }
      throw new Error(
        "The render is taking longer than expected. If it stays queued, make sure the render worker is running.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setPhase("error");
    }
  }

  const running = phase === "running";
  const activeIndex = stages.findIndex((s) => s.label === active);

  const doneBanner =
    phase === "done" ? (
      <div className="mb-5 rounded-xl border border-success/30 bg-success/10 p-5">
        <p className="flex items-center gap-2 font-medium text-success">
          <Check className="h-4 w-4" aria-hidden="true" />
          <AnimatedText text="Your reel is ready." per="word" preset="fade-in-blur" />
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {result.downloadUrl && (
            <a
              className="inline-flex h-9 items-center rounded-md bg-brand-gradient px-4 text-sm font-semibold text-graphite-950"
              href={result.downloadUrl}
            >
              Download MP4
            </a>
          )}
          {result.projectId && result.compositionId && (
            <a
              className="inline-flex h-9 items-center rounded-md border border-border-strong px-4 text-sm"
              href={`/projects/${result.projectId}/compositions/${result.compositionId}`}
            >
              Open composition
            </a>
          )}
          <a
            className="inline-flex h-9 items-center rounded-md border border-border-strong px-4 text-sm"
            href="/quick-reel"
          >
            New reel
          </a>
        </div>
        <p className="mt-3 text-xs text-subtle">
          The download link expires in about a minute; it is also on the Renders page. Change the
          skill below and press Create reel to regenerate with the same idea.
        </p>
      </div>
    ) : null;

  return (
    <div className="bg-card rounded-xl border border-border p-5">
      {doneBanner}
      <form onSubmit={run} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="qr-idea">Your idea</Label>
          <textarea
            id="qr-idea"
            name="idea"
            required
            minLength={10}
            maxLength={1500}
            rows={3}
            disabled={running}
            placeholder="A 20-second reel: 3 quick tips to film better videos with your phone."
            className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none disabled:opacity-60"
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="qr-platform">Platform</Label>
            <Select
              id="qr-platform"
              name="platform"
              value={platform}
              onChange={(e) => setPlatform(e.target.value)}
              disabled={running}
            >
              {PLATFORM_IDS.map((id) => (
                <option key={id} value={id}>
                  {PLATFORM_PRESETS[id].name} ({PLATFORM_PRESETS[id].aspect})
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="qr-duration">Duration (s)</Label>
            <Input
              id="qr-duration"
              name="duration"
              type="number"
              min={5}
              max={180}
              defaultValue={String(preset.defaultSeconds)}
              disabled={running}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="qr-tone">Tone</Label>
            <Input
              id="qr-tone"
              name="tone"
              defaultValue="confident and warm"
              maxLength={80}
              disabled={running}
            />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="qr-voice">Narrator voice</Label>
            <Select id="qr-voice" name="voice" defaultValue="" disabled={running}>
              <option value="">Auto (best available)</option>
              {voices.map((v) => (
                <option key={v.value} value={v.value}>
                  {v.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="qr-skill">Creative skill</Label>
            <Select id="qr-skill" name="skill" defaultValue="" disabled={running}>
              <option value="">Auto (use all my skills)</option>
              {skills.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {s.kind}
                </option>
              ))}
            </Select>
          </div>
        </div>
        {connectors.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="qr-visual-source">Scene visuals</Label>
              <Select
                id="qr-visual-source"
                name="visualSource"
                value={visualSource}
                onChange={(event) => setVisualSource(event.target.value)}
                disabled={running}
              >
                <option value="ai">AI images (providers)</option>
                <option value="connector">Connector tool (MCP)</option>
              </Select>
            </div>
            {visualSource === "connector" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="qr-connector">Connector tool</Label>
                <Select
                  id="qr-connector"
                  name="connector"
                  value={connectorChoice}
                  onChange={(event) => setConnectorChoice(event.target.value)}
                  disabled={running}
                >
                  {connectors.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        )}
        {visualSource === "connector" && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="qr-connector-args">Tool arguments (JSON template)</Label>
            <textarea
              id="qr-connector-args"
              name="connectorArgs"
              rows={2}
              defaultValue={'{"prompt":"{{prompt}}"}'}
              disabled={running}
              className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 font-mono text-xs text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none disabled:opacity-60"
            />
            <p className="text-xs text-subtle">
              Placeholders: {"{{prompt}}"}, {"{{scene}}"}, {"{{scene_id}}"}, {"{{scene_index}}"},{" "}
              {"{{idea}}"}, {"{{width}}"}, {"{{height}}"}
            </p>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="qr-audience">Audience</Label>
            <Input
              id="qr-audience"
              name="audience"
              defaultValue="general audience"
              maxLength={160}
              disabled={running}
            />
          </div>
          <div className="flex flex-col justify-end gap-2 text-sm">
            {visualSource === "ai" && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  name="includeImages"
                  defaultChecked
                  disabled={running}
                  className="h-4 w-4 accent-orange-500"
                />
                Generate scene images
              </label>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                name="useSkills"
                defaultChecked
                disabled={running}
                className="h-4 w-4 accent-orange-500"
              />
              Use my Skill Library (hooks, templates, frameworks)
            </label>
          </div>
        </div>
        <p className="-mt-1 text-xs text-subtle">
          {preset.name}: {preset.aspect} · {preset.minSeconds}–{preset.maxSeconds}s. Keep this tab
          open while it builds.
        </p>
        <div>
          <Button type="submit" disabled={running}>
            {running ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> Building…
              </>
            ) : (
              <>
                <Sparkles className="mr-2 h-4 w-4" aria-hidden="true" /> Create reel
              </>
            )}
          </Button>
        </div>
      </form>

      {phase !== "idle" && (
        <div className="mt-5 border-t border-border pt-4">
          <div className="mb-2 flex items-center justify-between text-xs text-subtle">
            <span>{phase === "error" ? "Stopped" : active || "Starting…"}</span>
            <span className="inline-flex items-baseline gap-0.5 text-foreground">
              <SlidingNumber value={Math.round(progress * 100)} />
              <span>%</span>
            </span>
          </div>
          <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-graphite-800">
            <div
              className="h-full rounded-full bg-brand-gradient transition-[width] duration-500"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
          <ol className="grid gap-1 sm:grid-cols-2">
            {stages.map((s, i) => {
              const state =
                i < activeIndex
                  ? "done"
                  : i === activeIndex
                    ? phase === "error"
                      ? "error"
                      : "active"
                    : "pending";
              return (
                <li key={s.key} className="flex items-center gap-2 text-sm">
                  {state === "done" ? (
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                  ) : state === "active" ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-orange-400"
                      aria-hidden="true"
                    />
                  ) : state === "error" ? (
                    <span className="h-3.5 w-3.5 rounded-full bg-danger" aria-hidden="true" />
                  ) : (
                    <span className="h-3.5 w-3.5 rounded-full border border-border-strong" />
                  )}
                  <span className={state === "pending" ? "text-subtle" : ""}>{s.label}</span>
                </li>
              );
            })}
          </ol>
          {log.length > 0 && (
            <div className="mt-3 flex flex-col gap-0.5">
              {log.map((line, i) => (
                <p key={i} className="truncate text-xs text-subtle">
                  {line}
                </p>
              ))}
            </div>
          )}
          {error && (
            <p className="mt-3 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
