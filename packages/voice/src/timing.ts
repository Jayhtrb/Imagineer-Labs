import type { WordTiming } from "./types";

/** Groups per-character timings (seconds) into word timings (ms). */
export function wordsFromCharacterAlignment(
  characters: readonly string[],
  starts: readonly number[],
  ends: readonly number[],
): WordTiming[] {
  const words: WordTiming[] = [];
  let current: WordTiming | null = null;
  for (let i = 0; i < characters.length; i++) {
    const ch = characters[i] ?? "";
    if (/\s/.test(ch)) {
      if (current) words.push(current);
      current = null;
      continue;
    }
    const start = Math.round((starts[i] ?? 0) * 1000);
    const end = Math.round((ends[i] ?? starts[i] ?? 0) * 1000);
    if (!current) current = { text: ch, startMs: start, endMs: end };
    else {
      current.text += ch;
      current.endMs = Math.max(current.endMs, end);
    }
  }
  if (current) words.push(current);
  return words;
}

/**
 * Approximates word timings by distributing the audio duration across words
 * in proportion to their length (punctuation adds a pause). Used when the
 * provider returns no timestamps; marked `timingSource: "estimated"`.
 */
export function estimateWordTimings(text: string, durationMs: number): WordTiming[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || durationMs <= 0) return [];
  const weights = tokens.map(
    (t) => t.length + 1 + (/[.!?]$/.test(t) ? 3 : /[,;:]$/.test(t) ? 1.5 : 0),
  );
  const total = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  return tokens.map((token, i) => {
    const span = (weights[i]! / total) * durationMs;
    const word = {
      text: token,
      startMs: Math.round(cursor),
      endMs: Math.round(cursor + span * 0.85),
    };
    cursor += span;
    return word;
  });
}
