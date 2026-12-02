import { Activity, AudioLines, Clapperboard, Gauge, Ruler, Timer } from "lucide-react";
import type { Probe } from "@imagineer/analyzer";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDuration } from "./video-card";

function Stat({ icon: Icon, label, value }: { icon: typeof Timer; label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface-raised px-3 py-2">
      <span className="flex items-center gap-1.5 text-xs text-subtle">
        <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {label}
      </span>
      <span className="mt-0.5 block text-sm font-medium text-foreground">{value}</span>
    </div>
  );
}

export function ProbePanel({ probe }: { probe: Probe }) {
  const audio = probe.hasAudio ? (probe.hasVoice ? "Voice + audio" : "Audio") : "Silent";
  return (
    <Card>
      <CardHeader>
        <CardTitle>Probe</CardTitle>
        <CardDescription>Structural facts measured by the render worker.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <Stat icon={Timer} label="Duration" value={formatDuration(probe.durationSeconds)} />
          <Stat icon={Ruler} label="Resolution" value={`${probe.width}×${probe.height}`} />
          <Stat icon={Gauge} label="Frame rate" value={`${probe.fps} fps`} />
          <Stat icon={AudioLines} label="Audio" value={audio} />
          <Stat icon={Clapperboard} label="Scene cuts" value={String(probe.cuts.length)} />
        </div>

        {probe.cuts.length > 0 && (
          <div>
            <h4 className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
              <Activity className="h-4 w-4 text-subtle" aria-hidden="true" /> Detected cuts
            </h4>
            <ul className="flex flex-wrap gap-1.5">
              {probe.cuts.map((cut, i) => (
                <li
                  key={i}
                  className="rounded-md border border-border bg-surface-raised px-2 py-1 text-xs text-muted"
                >
                  {formatDuration(cut.at)}
                  {cut.strength != null ? ` · ${cut.strength.toFixed(2)}` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}

        {probe.scenes.length > 0 && (
          <div>
            <h4 className="mb-1.5 text-sm font-semibold">Scene spans</h4>
            <ul className="flex flex-col gap-1">
              {probe.scenes.map((scene, i) => (
                <li key={i} className="text-xs text-muted">
                  <span className="font-medium text-foreground">Scene {i + 1}</span> ·{" "}
                  {formatDuration(scene.start)}–{formatDuration(scene.end)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
