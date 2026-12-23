/**
 * Offline code assistant: a deterministic "model" that understands common
 * visual and animation requests. Powers local development, demos and tests
 * without any API key — and behaves like a real model as far as the rest of
 * the system is concerned (same prompt in, same JSON Patch out).
 */
import {
  directorMessageText,
  type DirectorCompletion,
  type DirectorLLM,
} from "@imagineer/director";
import { ASSISTANT_TASK } from "./assistant";
import type { PatchOperation } from "./patch";

interface Layer {
  id: string;
  type: string;
  fontSize?: number;
  enter?: { durationInFrames?: number };
  exit?: { durationInFrames?: number };
  durationInFrames?: number;
  from?: number;
  animations?: unknown[];
}
interface Scene {
  id: string;
  durationInFrames: number;
  layers?: Layer[];
}

const COLORS: Record<string, string> = {
  orange: "#ff6b1a",
  purple: "#8b5cf6",
  white: "#f5f6f8",
  black: "#0b0c0f",
  red: "#ef4444",
  blue: "#3b82f6",
  green: "#22c55e",
  yellow: "#facc15",
  pink: "#ec4899",
  graphite: "#1d2026",
};

function readInput(prompt: string): {
  instruction: string;
  document: unknown;
  canvas: { width: number; height: number; fps: number };
} {
  const index = prompt.indexOf("INPUT:\n");
  const line = prompt.slice(index + 7).split("\n")[0] ?? "{}";
  return JSON.parse(line);
}

function scenesOf(document: unknown): { pointer: string; scene: Scene }[] {
  const doc = document as { scenes?: Scene[]; layers?: Layer[] } & Scene;
  if (Array.isArray(doc.scenes))
    return doc.scenes.map((scene, i) => ({ pointer: `/scenes/${i}`, scene }));
  return [{ pointer: "", scene: doc }];
}

function pickColor(text: string): string | null {
  const hex = /#[0-9a-f]{6}\b/i.exec(text);
  if (hex) return hex[0].toLowerCase();
  for (const [name, value] of Object.entries(COLORS))
    if (new RegExp(`\\b${name}\\b`).test(text)) return value;
  return null;
}

/** Plans the edit for one instruction. Exported for tests. */
export function planEdit(
  instruction: string,
  document: unknown,
  fps = 30,
): { summary: string; changes: PatchOperation[] } {
  const text = instruction.toLowerCase();
  const changes: PatchOperation[] = [];
  const done: string[] = [];
  const scenes = scenesOf(document);
  const textLayers = scenes.flatMap(({ pointer, scene }) =>
    (scene.layers ?? []).flatMap((layer, j) =>
      layer.type === "text" ? [{ pointer: `${pointer}/layers/${j}`, layer, scene }] : [],
    ),
  );
  // "title"/"headline" narrows to the first text layer of each scene.
  const targets = /\b(title|headline|heading)\b/.test(text)
    ? scenes.flatMap(({ pointer, scene }) => {
        const j = (scene.layers ?? []).findIndex((l) => l.type === "text");
        return j < 0
          ? []
          : [{ pointer: `${pointer}/layers/${j}`, layer: scene.layers![j]!, scene }];
      })
    : textLayers;
  const frames = (seconds: number) => Math.max(1, Math.round(seconds * fps));

  const preset =
    (/\bbounc|\bpop\b|\bspring/.test(text) && { type: "pop", easing: "easeOutBack", d: 0.6 }) ||
    (/\bslide/.test(text) && {
      type: /\bdown\b|from (the )?top/.test(text)
        ? "slideDown"
        : /\bleft\b/.test(text)
          ? "slideLeft"
          : /\bright\b/.test(text)
            ? "slideRight"
            : "slideUp",
      easing: "easeOut",
      d: 0.5,
    }) ||
    (/\bzoom/.test(text) && { type: "zoom", easing: "easeOut", d: 0.6 }) ||
    (/\bblur/.test(text) && { type: "blur", easing: "easeOut", d: 0.6 }) ||
    (/\bfade/.test(text) && { type: "fade", easing: "easeInOut", d: 0.5 }) ||
    null;
  if (preset) {
    for (const t of targets) {
      changes.push({
        op: "replace",
        path: `${t.pointer}/enter`,
        value: {
          type: preset.type,
          durationInFrames: frames(preset.d),
          easing: preset.easing,
          distance: 80,
        },
      });
    }
    if (targets.length)
      done.push(
        `${preset.type} entrance on ${targets.length} text layer${targets.length === 1 ? "" : "s"}`,
      );
  }

  if (/\btypewriter|type (it )?out|typing/.test(text)) {
    for (const t of targets)
      changes.push({ op: "replace", path: `${t.pointer}/typewriterFrames`, value: frames(1) });
    if (targets.length) done.push("typewriter reveal");
  }

  if (/\b(pulse|breathe|heartbeat)/.test(text)) {
    for (const t of targets) {
      const length = t.layer.durationInFrames ?? t.scene.durationInFrames - (t.layer.from ?? 0);
      const beat = Math.max(2, Math.floor(Math.min(length - 1, frames(1)) / 2));
      changes.push({
        op: "add",
        path: `${t.pointer}/animations/-`,
        value: {
          property: "scale",
          keyframes: [
            { frame: 0, value: 1, easing: "easeInOut" },
            { frame: beat, value: 1.08, easing: "easeInOut" },
            { frame: beat * 2, value: 1, easing: "easeInOut" },
          ],
        },
      });
    }
    if (targets.length) done.push("pulse animation");
  }

  if (/\b(spin|rotate)/.test(text)) {
    for (const t of targets) {
      const length = t.layer.durationInFrames ?? t.scene.durationInFrames - (t.layer.from ?? 0);
      changes.push({
        op: "add",
        path: `${t.pointer}/animations/-`,
        value: {
          property: "rotation",
          keyframes: [
            { frame: 0, value: -8, easing: "easeOut" },
            { frame: Math.max(1, Math.min(length - 1, frames(0.8))), value: 0, easing: "easeOut" },
          ],
        },
      });
    }
    if (targets.length) done.push("rotation animation");
  }

  const bigger = /\b(bigger|larger|increase)\b/.test(text);
  const smaller = /\b(smaller|decrease|shrink)\b/.test(text);
  if ((bigger || smaller) && /\b(text|font|title|headline|heading)/.test(text)) {
    const factor = bigger ? 1.25 : 0.8;
    for (const t of targets) {
      changes.push({
        op: "replace",
        path: `${t.pointer}/fontSize`,
        value: Math.round((t.layer.fontSize ?? 64) * factor),
      });
    }
    if (targets.length) done.push(`${bigger ? "larger" : "smaller"} text`);
  }

  const slower = /\bslower\b/.test(text);
  const faster = /\b(faster|snappier|quicker)\b/.test(text);
  if (slower || faster) {
    const factor = slower ? 1.5 : 0.6;
    const before = changes.length;
    for (const t of textLayers) {
      for (const key of ["enter", "exit"] as const) {
        const d = t.layer[key]?.durationInFrames;
        if (d)
          changes.push({
            op: "replace",
            path: `${t.pointer}/${key}/durationInFrames`,
            value: Math.max(1, Math.round(d * factor)),
          });
      }
    }
    if (changes.length > before) done.push(`${slower ? "slower" : "faster"} animations`);
  }

  const color = pickColor(text);
  if (color && /\bbackground|\bbg\b/.test(text)) {
    for (const { pointer } of scenes)
      changes.push({ op: "replace", path: `${pointer}/background`, value: color });
    done.push(`background ${color}`);
  } else if (color && /\b(text|title|headline|heading|font|color|colour)/.test(text)) {
    for (const t of targets)
      changes.push({ op: "replace", path: `${t.pointer}/fill`, value: color });
    if (targets.length) done.push(`text color ${color}`);
  }

  if (/\b(transition|crossfade|wipe)/.test(text)) {
    const type = /\bwipe/.test(text)
      ? "wipe"
      : /\bslide/.test(text)
        ? "slide"
        : /\bzoom/.test(text)
          ? "zoom"
          : "fade";
    // The first scene (or a single scoped scene) has no previous scene to overlap.
    scenes.forEach(({ pointer, scene }, i) => {
      if (i === 0) return;
      changes.push({
        op: "replace",
        path: `${pointer}/transitionIn`,
        value: {
          type,
          durationInFrames: Math.min(frames(0.5), scene.durationInFrames),
          direction: "left",
          easing: "easeInOut",
        },
      });
    });
    if (scenes.length > 1) done.push(`${type} transitions`);
  }

  if (changes.length === 0) {
    return {
      summary:
        "I couldn't map that request to a change in this composition. Try e.g. “make the title bounce in”, “slower animations” or “purple background”.",
      changes: [],
    };
  }
  return { summary: `Applied ${done.join(", ")}.`, changes };
}

export class MockCodeAssistantLLM implements DirectorLLM {
  readonly id: string;
  readonly label: string;

  constructor(options: { id?: string; label?: string } = {}) {
    this.id = options.id ?? "mock:code-assistant";
    this.label = options.label ?? "Offline assistant (mock)";
  }

  async complete(request: Parameters<DirectorLLM["complete"]>[0]): Promise<DirectorCompletion> {
    if (request.task !== ASSISTANT_TASK)
      throw new Error(`The offline assistant can't do "${request.task}".`);
    const firstMessage = request.messages.find((m) => m.role === "user");
    const first = firstMessage ? directorMessageText(firstMessage.content) : "";
    const input = readInput(first);
    const plan = planEdit(input.instruction, input.document, input.canvas?.fps ?? 30);
    const text = JSON.stringify(plan);
    return {
      text,
      model: "mock-code-assistant-1",
      inputTokens: Math.ceil(first.length / 4),
      outputTokens: Math.ceil(text.length / 4),
    };
  }
}
