import { PLATFORM_IDS, type PlatformId, type ViralityInput } from "./schemas";

/** Platform-specific scoring guidance: hook window, pacing, retention, CTA. */
const PLATFORM_GUIDANCE: Record<PlatformId, string> = {
  youtube:
    "Long-form (30s–10m). The hook has up to 8 seconds to land; reward strong chapter structure, pacing that survives skips, and a clear CTA that fits mid-roll/end-screen placement.",
  youtube_shorts:
    "Vertical, 10–60s, loopable. The hook must land in ~2 seconds; reward pattern interrupts, tight pacing, no dead air, and a CTA that works when the video loops.",
  tiktok:
    "Vertical, 10–180s, native and energetic. The hook must land in ~2 seconds; reward text-on-screen, fast cuts, sound-off readability, and trend-aware framing.",
  instagram_reels:
    "Vertical, 10–90s, aesthetic and fast. The hook must land in ~3 seconds; reward clean composition, captions above the bottom UI, and shareable/rewatchable moments.",
  instagram_feed:
    "Portrait 4:5, 5–60s, usually muted. The hook must land in ~3 seconds; reward on-screen text carrying the story and a low-friction CTA for a feed scroll.",
  linkedin:
    "Square 1:1, 15–180s, professional and insight-led. The hook has ~4 seconds; reward credibility, muted-first readability, and a CTA framed as a next step rather than a sell.",
  x: "16:9, 5–140s, short and opinionated. The hook must land in ~3 seconds; reward a sharp point of view, punchy pacing, and a CTA that survives a mute+autoplay feed.",
  custom:
    "No platform constraints. Apply general virality principles: early hook, clear message, strong retention loops, and a concrete CTA.",
};

export const PLATFORM_LABELS: Record<PlatformId, string> = {
  youtube: "YouTube",
  youtube_shorts: "YouTube Shorts",
  tiktok: "TikTok",
  instagram_reels: "Instagram Reels",
  instagram_feed: "Instagram feed",
  linkedin: "LinkedIn",
  x: "X (Twitter)",
  custom: "Custom",
};

export const viralitySystem = [
  "You are an expert short-form video strategist and retention analyst.",
  "You score one creator artefact (a hook, script or storyboard) for virality across five 0-100 dimensions: hookStrength, retention, clarity, platformFit, and overall.",
  "Be specific, honest and constructive. Cite concrete moments from the content, never generic praise.",
  "Your answer must be a single valid JSON object matching the requested schema — no prose, no markdown fences.",
].join("\n");

function contentText(content: Record<string, unknown>): string {
  const text = content["text"];
  if (typeof text === "string" && text.trim()) return text.trim();
  return JSON.stringify(content, null, 2);
}

/** Builds the user prompt for a virality review, tuned to the target platform. */
export function buildViralityPrompt(input: ViralityInput, platform?: PlatformId | null): string {
  const target = platform ?? null;
  const label = target ? PLATFORM_LABELS[target] : "Custom / unspecified";
  const guidance = target ? PLATFORM_GUIDANCE[target] : PLATFORM_GUIDANCE.custom;

  return [
    `Target type: ${input.targetType}`,
    `Platform: ${label}`,
    "",
    "Content to review:",
    contentText(input.content),
    "",
    "Score it 0-100 on each dimension:",
    "- hookStrength: does it grab attention within the platform's hook window?",
    "- retention: does it hold attention across beats, acts or scene boundaries?",
    "- clarity: is the message immediately understandable?",
    "- platformFit: do pacing, format, length and CTA match the platform?",
    "- overall: a weighted summary you would put on a dashboard.",
    "",
    `Platform guidance: ${guidance}`,
    "",
    "Then provide feedback:",
    "- strengths: what already works (string array)",
    "- weaknesses: what will lose viewers (string array)",
    "- suggestions: specific, ranked fixes (string array)",
    "- improvedVersion: an optional rewritten version of the content",
    "- headline: a one-line verdict summarizing the score",
    "",
    "Return ONLY valid JSON matching the requested schema.",
    "",
    `Allowed platforms: ${PLATFORM_IDS.join(", ")}`,
  ].join("\n");
}
