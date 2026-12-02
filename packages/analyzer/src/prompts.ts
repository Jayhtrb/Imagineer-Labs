import type { Probe } from "./schemas";

export const systemPrompt = [
  "You are a video-production analyst. You read the structural facts of an imported reference video and write a concise, production-ready reading of it.",
  "Answer ONLY with a single JSON object. The object must match this shape exactly:",
  "{",
  '  "insights": {',
  '    "hooks": [{ "type": string, "description": string, "timestamp"?: number }],',
  '    "pacing": { "overall": string, "cutsPerMinute"?: number, "notes": string },',
  '    "scenes": [{ "index": number, "start": number, "end": number, "summary": string, "purpose": string }],',
  '    "transitions": [{ "type": string, "notes": string }],',
  '    "narration": { "tone": string, "style": string, "observations": string },',
  '    "visualPatterns": [{ "pattern": string, "description": string }]',
  "  },",
  '  "guidance": {',
  '    "recommendations": string[],',
  '    "templates": [{ "name": string, "description": string }],',
  '    "dos": string[],',
  '    "donts": string[]',
  "  }",
  "}",
  "Do not include commentary, markdown fences or any text outside the JSON object.",
].join("\n");

function optionalNumber(value: number | undefined): string {
  return value == null || !Number.isFinite(value) ? "unknown" : String(value);
}

/**
 * Renders the reference video's probe into a compact prompt for the model.
 * Everything is textual and the model returns only `analysisOutputSchema` JSON.
 */
export function buildPrompt(meta: {
  name: string;
  description?: string | null;
  probe?: Probe | null;
}): string {
  const p = meta.probe;
  const cuts =
    p && p.cuts.length
      ? p.cuts
          .map(
            (c) => `${c.at.toFixed(2)}s${c.strength != null ? ` (${c.strength.toFixed(2)})` : ""}`,
          )
          .join(", ")
      : "none detected";
  const scenes = p?.scenes?.length
    ? p.scenes.map((s) => `${s.start.toFixed(1)}–${s.end.toFixed(1)}s`).join(", ")
    : "none";

  return [
    `Analyze this reference video and return production guidance.`,
    `Name: ${meta.name}`,
    meta.description ? `Description: ${meta.description}` : "",
    `Duration: ${optionalNumber(p?.durationSeconds)}s`,
    `Resolution: ${p ? `${p.width}x${p.height}` : "unknown"}`,
    `Frame rate: ${optionalNumber(p?.fps)} fps`,
    `Audio: ${p ? (p.hasAudio ? "present" : "absent") : "unknown"}`,
    `Detected scene cuts: ${cuts}`,
    `Scene spans: ${scenes}`,
    "",
    "Use these facts to ground the insights (hooks, pacing, scenes, transitions, narration, visual patterns) and the actionable guidance (recommendations, reusable templates, dos and donts).",
  ]
    .filter((line) => line !== "")
    .join("\n");
}
