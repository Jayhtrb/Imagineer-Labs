"use client";

import { EMOTIONS, type Voice } from "@imagineer/voice";
import { AudioLines, Loader2, Mic, Play, Plus, RefreshCw, Trash2, Wand2 } from "lucide-react";
import { useActionState, useEffect, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import type { SegmentSummary, VoiceConnectionOption } from "@/lib/voice/service";
import { cn } from "@/lib/utils";
import type { VideoActionState } from "../actions";
import {
  createSegmentAction,
  deleteSegmentAction,
  generateSegmentAction,
  listVoicesAction,
  placeSegmentAction,
  previewVoiceAction,
  selectTakeAction,
} from "../voice-actions";

const LANGUAGES = [
  ["", "Auto-detect"],
  ["en", "English"],
  ["es", "Spanish"],
  ["fr", "French"],
  ["de", "German"],
  ["it", "Italian"],
  ["pt", "Portuguese"],
  ["nl", "Dutch"],
  ["pl", "Polish"],
  ["hi", "Hindi"],
  ["ja", "Japanese"],
  ["zh", "Chinese"],
  ["ar", "Arabic"],
] as const;

interface NarrationPanelProps {
  projectId: string;
  compositionId: string;
  scenes: { id: string; name: string }[];
  segments: SegmentSummary[];
  connections: VoiceConnectionOption[];
  canEdit: boolean;
}

export function NarrationPanel({
  projectId,
  compositionId,
  scenes,
  segments,
  connections,
  canEdit,
}: NarrationPanelProps) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      {segments.length === 0 ? (
        <p className="py-3 text-center text-sm text-subtle">No narration yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {segments.map((segment) => (
            <SegmentItem
              key={segment.id}
              segment={segment}
              compositionId={compositionId}
              scenes={scenes}
              canEdit={canEdit}
            />
          ))}
        </ul>
      )}
      {canEdit &&
        (connections.length === 0 ? (
          <p className="text-xs text-subtle">
            Add an ElevenLabs, OpenAI, Sarvam AI or self-hosted speech connection in the API Hub to
            generate narration.
          </p>
        ) : (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add narration
          </Button>
        ))}
      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title="Add narration"
        description="Write a line, pick a voice, and generate it."
        className="max-w-xl"
      >
        {adding && (
          <SegmentForm
            projectId={projectId}
            compositionId={compositionId}
            scenes={scenes}
            connections={connections}
            onDone={() => setAdding(false)}
          />
        )}
      </Modal>
    </div>
  );
}

function SegmentForm({
  projectId,
  compositionId,
  scenes,
  connections,
  onDone,
}: Omit<NarrationPanelProps, "segments" | "canEdit"> & { onDone: () => void }) {
  const [state, action, pending] = useActionState<VideoActionState, FormData>(
    createSegmentAction,
    {},
  );
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const [modelId, setModelId] = useState(connections[0]?.defaultModelId ?? "");
  const [language, setLanguage] = useState(connections[0]?.capabilities.languages?.[0]?.code ?? "");
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceId, setVoiceId] = useState("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loadingVoices, startLoading] = useTransition();
  const [previewing, startPreview] = useTransition();
  const connection = connections.find((c) => c.id === connectionId);
  const caps = connection?.capabilities;
  const voice = voices?.find((v) => v.id === voiceId);
  const models = connection?.models ?? [];
  // Providers with a fixed language list (Sarvam) need an explicit language.
  const providerLanguages = caps?.languages;

  const chooseVoice = (id: string, list: Voice[] | null) => {
    setVoiceId(id);
    setPreviewUrl(null);
    const chosen = list?.find((v) => v.id === id);
    if (providerLanguages && chosen?.languages?.length === 1) setLanguage(chosen.languages[0]!);
  };

  useEffect(() => {
    if (state.ok) onDone();
  }, [state, onDone]);

  useEffect(() => {
    if (!connectionId) return;
    startLoading(async () => {
      const result = await listVoicesAction(connectionId, modelId || undefined);
      const list = result.voices ?? [];
      setVoices(list);
      setVoiceError(result.error ?? null);
      setVoiceId(list[0]?.id ?? "");
      setPreviewUrl(null);
      if (list[0]?.languages?.length === 1) setLanguage(list[0].languages[0]!);
    });
  }, [connectionId, modelId]);

  const changeConnection = (id: string) => {
    const next = connections.find((c) => c.id === id);
    setConnectionId(id);
    setModelId(next?.defaultModelId ?? "");
    setLanguage(next?.capabilities.languages?.[0]?.code ?? "");
  };

  const preview = () =>
    voice &&
    startPreview(async () => {
      const result = await previewVoiceAction(connectionId, voice, {
        modelId: modelId || undefined,
        language: language || undefined,
      });
      setPreviewUrl(result.url ?? null);
      setVoiceError(result.error ?? (result.url ? null : "This voice has no preview."));
    });

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="compositionId" value={compositionId} />
      <input type="hidden" name="voiceName" value={voice?.name ?? ""} />
      <input type="hidden" name="modelId" value={modelId} />

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-scene">Scene</Label>
          <Select id="seg-scene" name="sceneId" defaultValue={scenes[0]?.id ?? ""}>
            {scenes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value="">Whole video</option>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-role">Track</Label>
          <Select id="seg-role" name="role" defaultValue="voiceover">
            <option value="voiceover">Voiceover</option>
            <option value="dialogue">Dialogue</option>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-speaker">Speaker (optional)</Label>
          <Input id="seg-speaker" name="speaker" maxLength={80} placeholder="Narrator" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-connection">Voice provider</Label>
          <Select
            id="seg-connection"
            name="connectionId"
            value={connectionId}
            onChange={(e) => changeConnection(e.target.value)}
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label} · {c.providerName}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {models.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-model">Model</Label>
          <Select id="seg-model" value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="seg-voice">Voice</Label>
        <div className="flex gap-2">
          <Select
            id="seg-voice"
            name="voiceId"
            value={voiceId}
            onChange={(e) => chooseVoice(e.target.value, voices)}
            disabled={loadingVoices || !voices?.length}
            className="flex-1"
          >
            {loadingVoices && <option>Loading voices…</option>}
            {voices?.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
                {!v.style && (v.gender || v.accent)
                  ? ` — ${[v.gender, v.accent].filter(Boolean).join(", ")}`
                  : v.style && v.accent
                    ? ` — ${v.accent}`
                    : ""}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            variant="secondary"
            onClick={preview}
            disabled={!voice || previewing}
            aria-label="Preview voice"
          >
            {previewing ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
        </div>
        {previewUrl && <audio src={previewUrl} controls autoPlay className="mt-1 h-8 w-full" />}
        {voiceError && <p className="text-xs text-danger">{voiceError}</p>}
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-language">Language</Label>
          {providerLanguages ? (
            <Select
              id="seg-language"
              name="language"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              required
            >
              {providerLanguages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </Select>
          ) : (
            <Select id="seg-language" name="language" defaultValue="">
              {LANGUAGES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-emotion">Emotion</Label>
          <Select
            id="seg-emotion"
            name="emotion"
            defaultValue="neutral"
            disabled={caps?.emotion === "none"}
          >
            {EMOTIONS.map((e) => (
              <option key={e} value={e}>
                {e[0]!.toUpperCase() + e.slice(1)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-speed">Pace</Label>
          <Input
            id="seg-speed"
            name="speed"
            type="number"
            step="0.05"
            min={caps?.speed?.min ?? 0.5}
            max={caps?.speed?.max ?? 2}
            defaultValue="1"
            disabled={!caps?.speed}
          />
        </div>
      </div>
      {caps?.stability && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-stability">Stability (0 = expressive, 1 = consistent)</Label>
          <Input
            id="seg-stability"
            name="stability"
            type="number"
            step="0.05"
            min={0}
            max={1}
            defaultValue="0.5"
          />
        </div>
      )}
      {(caps?.pitch || caps?.loudness || caps?.temperature) && (
        <div className="grid grid-cols-3 gap-3">
          {(
            [
              ["pitch", "Pitch", caps.pitch, "0", "0.05"],
              ["loudness", "Loudness", caps.loudness, "1", "0.1"],
              ["temperature", "Temperature", caps.temperature, "0.6", "0.01"],
            ] as const
          ).map(([name, label, range, value, step]) =>
            range ? (
              <div key={name} className="flex flex-col gap-1.5">
                <Label htmlFor={`seg-${name}`}>{label}</Label>
                <Input
                  id={`seg-${name}`}
                  name={name}
                  type="number"
                  step={step}
                  min={range.min}
                  max={range.max}
                  defaultValue={value}
                />
              </div>
            ) : null,
          )}
        </div>
      )}
      {(caps?.sampleRates?.length || caps?.audioCodecs?.length) && (
        <div className="grid grid-cols-2 gap-3">
          {caps.sampleRates?.length ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="seg-sample-rate">Sample rate</Label>
              <Select id="seg-sample-rate" name="sampleRate" defaultValue="">
                <option value="">Provider default</option>
                {caps.sampleRates.map((r) => (
                  <option key={r} value={r}>
                    {(r / 1000).toLocaleString("en-US")} kHz
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {caps.audioCodecs?.length ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="seg-codec">Audio codec</Label>
              <Select id="seg-codec" name="audioCodec" defaultValue={caps.audioCodecs[0]}>
                {caps.audioCodecs.map((c) => (
                  <option key={c} value={c}>
                    {c === "linear16" ? "Linear PCM (16-bit)" : c.toUpperCase()}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
        </div>
      )}
      {caps?.delivery && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seg-delivery">Delivery direction</Label>
          <Input
            id="seg-delivery"
            name="delivery"
            maxLength={300}
            placeholder="Warm and unhurried, like a documentary"
          />
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="seg-script">Script</Label>
        <textarea
          id="seg-script"
          name="script"
          required
          maxLength={caps?.maxCharacters ?? 5000}
          rows={4}
          className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
        />
      </div>

      <label className="flex items-center gap-2 text-sm text-muted">
        <input
          type="checkbox"
          name="generateNow"
          defaultChecked
          className="h-4 w-4 accent-orange-500"
        />
        Generate now{connection?.connectionProvider ? " (uses provider credits)" : ""}
      </label>
      <FormFeedback state={state.ok ? {} : state} />
      <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !voiceId}>
          <Mic className="h-4 w-4" aria-hidden="true" />
          {pending ? "Working…" : "Add narration"}
        </Button>
      </div>
    </form>
  );
}

function SegmentItem({
  segment,
  compositionId,
  scenes,
  canEdit,
}: {
  segment: SegmentSummary;
  compositionId: string;
  scenes: { id: string; name: string }[];
  canEdit: boolean;
}) {
  const [genState, genAction, generating] = useActionState<VideoActionState, FormData>(
    generateSegmentAction,
    {},
  );
  const [placeState, placeAction, placing] = useActionState<VideoActionState, FormData>(
    placeSegmentAction,
    {},
  );
  const [takeState, takeAction] = useActionState<VideoActionState, FormData>(selectTakeAction, {});
  const [, deleteAction, deleting] = useActionState<VideoActionState, FormData>(
    deleteSegmentAction,
    {},
  );
  const current = segment.takes.find((t) => t.id === segment.currentTakeId);
  const latest = segment.takes[0];
  const succeeded = segment.takes.filter((t) => t.status === "succeeded");
  const sceneName =
    scenes.find((s) => s.id === segment.sceneId)?.name ??
    (segment.sceneId ? segment.sceneId : "Whole video");
  const feedback = [genState, placeState, takeState].find((s) => s.nonce && (s.error || s.message));

  return (
    <li
      className="rounded-lg border border-border bg-surface-raised p-3"
      aria-label={`Narration: ${segment.script.slice(0, 40)}`}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <Badge tone={segment.role === "dialogue" ? "purple" : "orange"}>
          {segment.role === "dialogue" ? "Dialogue" : "Voiceover"}
        </Badge>
        <span className="text-muted">{sceneName}</span>
        {segment.speaker && <span className="text-foreground">· {segment.speaker}</span>}
        <span className="text-subtle">· {segment.voiceLabel}</span>
        {segment.onTimeline && <Badge tone="success">On timeline</Badge>}
      </div>
      <p className="mt-2 line-clamp-3 text-sm text-foreground">{segment.script}</p>

      {current?.status === "succeeded" && segment.audioUrl ? (
        <div className="mt-2 flex items-center gap-2">
          <AudioLines className="h-4 w-4 shrink-0 text-orange-300" aria-hidden="true" />
          <audio
            src={segment.audioUrl}
            controls
            preload="none"
            className="h-8 min-w-0 flex-1"
            aria-label="Selected take"
          />
          <span className="text-xs text-subtle tabular-nums">
            {((current.durationMs ?? 0) / 1000).toFixed(1)}s
          </span>
        </div>
      ) : (
        <p className="mt-2 text-xs text-subtle">
          {latest?.status === "generating" ? "Generating…" : "Not generated yet."}
        </p>
      )}
      {latest?.status === "failed" && latest.id !== segment.currentTakeId && (
        <p className="mt-1 text-xs text-danger">Last attempt failed: {latest.error}</p>
      )}
      {current && current.warnings.length > 0 && (
        <p className="mt-1 text-xs text-warning">{current.warnings.join(" ")}</p>
      )}

      {canEdit && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <form action={genAction}>
            <input type="hidden" name="segmentId" value={segment.id} />
            <Button
              type="submit"
              size="sm"
              variant={current ? "secondary" : "primary"}
              disabled={generating}
            >
              {generating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : current ? (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {generating ? "Generating…" : current ? "Regenerate" : "Generate"}
            </Button>
          </form>
          <form action={placeAction}>
            <input type="hidden" name="segmentId" value={segment.id} />
            <input type="hidden" name="compositionId" value={compositionId} />
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={!current || current.status !== "succeeded" || placing}
            >
              {segment.onTimeline ? "Update timeline" : "Add to timeline"}
            </Button>
          </form>
          {succeeded.length > 1 && (
            <form action={takeAction} className="flex items-center gap-1">
              <input type="hidden" name="segmentId" value={segment.id} />
              <label htmlFor={`take-${segment.id}`} className="sr-only">
                Take
              </label>
              <Select
                id={`take-${segment.id}`}
                name="generationId"
                defaultValue={segment.currentTakeId ?? ""}
                className="h-8 w-auto text-xs"
                onChange={(e) => e.currentTarget.form?.requestSubmit()}
              >
                {succeeded.map((t, i) => (
                  <option key={t.id} value={t.id}>
                    Take {succeeded.length - i} · {((t.durationMs ?? 0) / 1000).toFixed(1)}s
                  </option>
                ))}
              </Select>
            </form>
          )}
          <form action={deleteAction} className="ml-auto">
            <input type="hidden" name="segmentId" value={segment.id} />
            <Button
              type="submit"
              size="sm"
              variant="ghost"
              disabled={deleting}
              aria-label="Delete segment"
              className={cn("text-danger/80 hover:text-danger")}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </form>
        </div>
      )}
      {feedback && <FormFeedback state={feedback} className="mt-2" />}
    </li>
  );
}
