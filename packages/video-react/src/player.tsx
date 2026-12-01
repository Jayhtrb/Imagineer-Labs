/** @jsxRuntime automatic */
/** @jsxImportSource react */
"use client";

import {
  getAudioVolume,
  getAudioWindow,
  getCompositionDuration,
  synthesizeWav,
  type Composition,
} from "@imagineer/video-core";
import { Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CompositionFrame } from "./composition";

export interface PlayerProps {
  composition: Composition;
  /** Start playing when mounted. */
  autoPlay?: boolean;
  loop?: boolean;
  initialFrame?: number;
  className?: string;
  /** Called whenever the displayed frame changes. */
  onFrameChange?: (frame: number) => void;
}

export function formatTimecode(frame: number, fps: number): string {
  const totalSeconds = frame / fps;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  return `${String(minutes).padStart(2, "0")}:${seconds.toFixed(1).padStart(4, "0")}`;
}

/** Object URLs for each audio track; synth assets are rendered to WAV in the browser. */
function useAudioSources(composition: Composition): Map<string, string> {
  const sources = useMemo(() => {
    const map = new Map<string, { url: string; revoke: boolean }>();
    if (typeof window === "undefined" || typeof URL.createObjectURL !== "function") return map;
    for (const track of composition.audio) {
      const asset = composition.assets[track.assetId];
      if (!asset) continue;
      if (asset.kind === "synth") {
        const wav = synthesizeWav(asset, 22_050);
        map.set(track.id, {
          url: URL.createObjectURL(new Blob([wav.slice().buffer], { type: "audio/wav" })),
          revoke: true,
        });
      } else if (asset.kind === "audio") {
        map.set(track.id, { url: asset.src, revoke: false });
      }
    }
    return map;
  }, [composition]);

  useEffect(
    () => () => {
      for (const source of sources.values()) if (source.revoke) URL.revokeObjectURL(source.url);
    },
    [sources],
  );

  return useMemo(() => new Map([...sources].map(([id, s]) => [id, s.url])), [sources]);
}

/**
 * Real-time preview. Draws the same SVG frames as the server renderer, so the
 * preview matches the exported MP4 (except for font availability in the browser).
 */
export function Player({
  composition,
  autoPlay = false,
  loop = false,
  initialFrame = 0,
  className,
  onFrameChange,
}: PlayerProps) {
  const duration = Math.max(1, getCompositionDuration(composition));
  const [frame, setFrame] = useState(() => Math.min(initialFrame, duration - 1));
  const [playing, setPlaying] = useState(autoPlay);
  const [muted, setMuted] = useState(false);
  const audioSources = useAudioSources(composition);
  const audioRefs = useRef(new Map<string, HTMLAudioElement>());
  const clock = useRef<{ startFrame: number; startTime: number } | null>(null);
  const currentFrame = Math.min(frame, duration - 1);

  // Playback clock: frame derives from wall time so playback stays real-time.
  useEffect(() => {
    if (!playing) {
      clock.current = null;
      return;
    }
    let raf = 0;
    clock.current = {
      startFrame: currentFrame >= duration - 1 ? 0 : currentFrame,
      startTime: performance.now(),
    };
    const tick = (now: number) => {
      const c = clock.current!;
      let next = c.startFrame + Math.floor(((now - c.startTime) / 1000) * composition.fps);
      if (next >= duration) {
        if (loop) {
          clock.current = { startFrame: 0, startTime: now };
          next = 0;
        } else {
          setFrame(duration - 1);
          setPlaying(false);
          return;
        }
      }
      setFrame(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restart only on play state / timing changes
  }, [playing, composition.fps, duration, loop]);

  useEffect(() => {
    onFrameChange?.(currentFrame);
  }, [currentFrame, onFrameChange]);

  // Keep audio elements in sync with the visual clock.
  useEffect(() => {
    for (const track of composition.audio) {
      const audio = audioRefs.current.get(track.id);
      if (!audio) continue;
      const { start, end } = getAudioWindow(track, duration);
      const inWindow = currentFrame >= start && currentFrame < end;
      const expected = track.trimStartSeconds + (currentFrame - start) / composition.fps;
      audio.muted = muted;
      audio.volume = Math.min(1, getAudioVolume(track, currentFrame, duration));
      if (playing && inWindow) {
        if (Math.abs(audio.currentTime - expected) > 0.25) audio.currentTime = expected;
        if (audio.paused) void audio.play().catch(() => {});
      } else if (!audio.paused) {
        audio.pause();
      }
    }
  }, [currentFrame, playing, muted, composition, duration]);

  const toggle = useCallback(() => setPlaying((p) => !p), []);
  const seek = useCallback(
    (next: number) => {
      setPlaying(false);
      setFrame(Math.max(0, Math.min(duration - 1, Math.round(next))));
    },
    [duration],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement && event.key !== " ") return;
    if (event.key === " " || event.key === "k") {
      event.preventDefault();
      toggle();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      seek(currentFrame + (event.shiftKey ? composition.fps : 1));
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      seek(currentFrame - (event.shiftKey ? composition.fps : 1));
    }
  };

  const aspect = `${composition.width} / ${composition.height}`;

  return (
    <div
      className={[
        "group/player flex flex-col overflow-hidden rounded-lg border border-border bg-graphite-950",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      onKeyDown={onKeyDown}
      role="region"
      aria-label={`Preview: ${composition.name}`}
    >
      <div className="relative w-full bg-black" style={{ aspectRatio: aspect }}>
        <CompositionFrame
          composition={composition}
          frame={currentFrame}
          idPrefix="preview"
          width="100%"
          height="100%"
          className="absolute inset-0 block h-full w-full"
          role="img"
          aria-label={`${composition.name}, frame ${currentFrame + 1} of ${duration}`}
        />
        <button
          type="button"
          onClick={toggle}
          className="absolute inset-0 flex items-center justify-center bg-transparent text-white opacity-0 transition-opacity group-hover/player:opacity-100 focus-visible:opacity-100"
          aria-label={playing ? "Pause" : "Play"}
          tabIndex={-1}
        >
          {!playing && (
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-graphite-950/70 backdrop-blur">
              <Play className="h-6 w-6 translate-x-0.5" aria-hidden="true" />
            </span>
          )}
        </button>
      </div>

      <div className="flex items-center gap-3 border-t border-border bg-surface px-3 py-2">
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? "Pause" : "Play"}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-surface-raised"
        >
          {playing ? (
            <Pause className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Play className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          onClick={() => seek(0)}
          aria-label="Restart"
          className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-raised hover:text-foreground sm:flex"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
        <input
          type="range"
          min={0}
          max={duration - 1}
          step={1}
          value={currentFrame}
          onChange={(e) => seek(Number(e.target.value))}
          aria-label="Seek"
          aria-valuetext={`${formatTimecode(currentFrame, composition.fps)} of ${formatTimecode(duration, composition.fps)}`}
          className="h-1.5 min-w-0 flex-1 cursor-pointer accent-orange-500"
        />
        <span className="shrink-0 font-mono text-xs text-muted tabular-nums" aria-hidden="true">
          {formatTimecode(currentFrame, composition.fps)} /{" "}
          {formatTimecode(duration, composition.fps)}
        </span>
        {audioSources.size > 0 && (
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? "Unmute" : "Mute"}
            aria-pressed={muted}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-raised hover:text-foreground"
          >
            {muted ? (
              <VolumeX className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      {[...audioSources].map(([trackId, src]) => (
        <audio
          key={trackId}
          src={src}
          preload="auto"
          ref={(el) => {
            if (el) audioRefs.current.set(trackId, el);
            else audioRefs.current.delete(trackId);
          }}
        />
      ))}
    </div>
  );
}
