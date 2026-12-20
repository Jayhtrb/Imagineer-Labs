import {
  directorMessageText,
  type DirectorCompletion,
  type DirectorLLM,
  type DirectorMessage,
} from "./llm";
import { PLATFORM_PRESETS, type PlatformId } from "./presets";

/**
 * Offline director for development, tests and demos. Produces deterministic,
 * on-brief JSON for every task without any network or cost. It is a stand-in
 * for a real model, not a creative engine — quality comes from real providers.
 */

interface MockOptions {
  /** Throw this error on every call (to exercise provider fallback). */
  failWith?: Error;
  /** Return invalid output for the first N calls (to exercise JSON repair). */
  invalidResponses?: number;
  id?: string;
  label?: string;
}

const STOP = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "for",
  "to",
  "of",
  "in",
  "on",
  "with",
  "about",
  "that",
  "this",
  "our",
  "your",
  "we",
  "how",
  "why",
  "video",
  "make",
  "create",
  "explain",
  "explaining",
  "showing",
  "show",
]);

function topicOf(idea: string): string {
  const words = idea
    .split(/[.!?\n]/)[0]!
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w.toLowerCase()));
  return (words.slice(0, 4).join(" ") || "your idea").toLowerCase();
}

const title = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function trimWords(text: string, maxWords: number): string {
  const words = text.split(/\s+/);
  if (words.length <= maxWords) return text;
  return `${words
    .slice(0, Math.max(3, maxWords))
    .join(" ")
    .replace(/[,;:]$/, "")}.`;
}

const HOOKS: Record<string, (t: string) => string> = {
  question: (t) => `What if ${t} took half the effort?`,
  bold_claim: (t) => `Most people get ${t} completely wrong.`,
  statistic: (t) => `7 in 10 teams struggle with ${t}. Here's why.`,
  story: (t) => `One small team rethought ${t} — and it changed everything.`,
  contrast: (t) => `Everyone overcomplicates ${t}. It's simpler than you think.`,
  curiosity: (t) => `There's one ${t} move nobody talks about.`,
};
const HOOK_ORDER = ["bold_claim", "question", "statistic", "curiosity", "story", "contrast"];

const ANGLES = [
  {
    title: (t: string) => `The ${title(t)} playbook`,
    angle: "A practical, step-by-step guide with one clear takeaway per scene.",
    tone: "confident",
  },
  {
    title: (t: string) => `What nobody tells you about ${t}`,
    angle: "Myth-busting: challenge a common belief, then reveal the better approach.",
    tone: "bold",
  },
  {
    title: (t: string) => `${title(t)}, explained fast`,
    angle: "A rapid explainer that builds from problem to payoff with momentum.",
    tone: "energetic",
  },
  {
    title: (t: string) => `A story about ${t}`,
    angle: "Narrative arc: a relatable before/after story that earns the call to action.",
    tone: "warm",
  },
];

const PLAN: { maxSeconds: number; purposes: string[] }[] = [
  { maxSeconds: 20, purposes: ["hook", "insight", "cta"] },
  { maxSeconds: 45, purposes: ["hook", "problem", "insight", "proof", "cta"] },
  { maxSeconds: 90, purposes: ["hook", "setup", "problem", "insight", "proof", "demo", "cta"] },
  {
    maxSeconds: Infinity,
    purposes: ["hook", "setup", "problem", "insight", "proof", "demo", "payoff", "proof", "cta"],
  },
];

const LAYOUT_FOR: Record<string, string> = {
  hook: "title",
  setup: "statement",
  problem: "bullets",
  insight: "split",
  proof: "stat",
  demo: "steps",
  payoff: "statement",
  cta: "cta",
};
const ENTRANCES = ["pop", "slide", "fade", "zoom", "blur", "typewriter"];
const TRANSITIONS = ["fade", "slide", "wipe", "zoom", "cut"];

function sceneFor(
  purpose: string,
  t: string,
  seconds: number,
  i: number,
  brief: Brief,
  variant: number,
) {
  const words = Math.max(4, Math.floor(seconds * 2.3));
  const T = title(t);
  const content: Record<
    string,
    {
      headline: string;
      subtext?: string;
      items?: string[];
      stat?: { value: string; label: string };
      narration: string;
    }
  > = {
    hook: {
      headline: brief.hook ?? `Rethink ${t}`,
      subtext: brief.brandName,
      narration: brief.hook ?? `Let's talk about ${t}.`,
    },
    setup: {
      headline: `Why ${t} matters now`,
      subtext: "The stakes are higher than they look.",
      narration: `Here's the context. ${T} touches almost everything we do, and small improvements compound quickly.`,
    },
    problem: {
      headline: "What gets in the way",
      items: ["Too many moving parts", "No shared playbook", "Results that are hard to measure"],
      narration: `The problem isn't effort. It's too many moving parts, no shared playbook, and results nobody can measure.`,
    },
    insight: {
      headline: `The shift: make ${t} simple`,
      subtext: "Focus on the one lever that matters.",
      narration: `The insight is simple: focus on the one lever that matters most, and let everything else follow.`,
    },
    proof: {
      headline: "The results speak",
      stat: { value: `${40 + (hash(t + i) % 50)}%`, label: "faster, on average" },
      narration: `Teams that made this shift moved faster on average, with less rework and clearer ownership.`,
    },
    demo: {
      headline: "How to start",
      items: ["Pick one goal", "Remove one step", "Measure weekly"],
      narration: `Start small. Pick one goal, remove one unnecessary step, and measure the result every week.`,
    },
    payoff: {
      headline: "Small changes. Big momentum.",
      subtext: `That's ${t}, done right.`,
      narration: `Small changes create big momentum. That's what ${t} looks like when it's done right.`,
    },
    cta: {
      headline: "Your move.",
      items: [brief.callToAction ?? "Get started"],
      subtext: brief.brandName,
      narration: `${brief.callToAction ?? "Start today"}. Your future self will thank you.`,
    },
  };
  const c = content[purpose] ?? content.insight!;
  const speaker = purpose === "proof" ? "Expert" : "Narrator";
  return {
    title: title(purpose === "cta" ? "Call to action" : purpose),
    purpose,
    durationSeconds: seconds,
    visual: {
      layout: LAYOUT_FOR[purpose] ?? "title",
      headline: c.headline,
      ...(c.subtext ? { subtext: c.subtext } : {}),
      ...(c.items ? { items: c.items } : {}),
      ...(c.stat ? { stat: c.stat } : {}),
      background: (["glow", "gradient", "radial", "solid"] as const)[(i + variant) % 4],
    },
    animation: {
      entrance: ENTRANCES[(i + variant) % ENTRANCES.length],
      emphasis: purpose === "hook" ? "pulse" : purpose === "insight" ? "draw" : "none",
    },
    transition: {
      type: i === 0 ? "cut" : TRANSITIONS[(i - 1 + variant) % TRANSITIONS.length],
      direction: i % 2 ? "left" : "up",
      durationSeconds: 0.5,
    },
    narration: {
      speaker,
      text: trimWords(c.narration, words),
      emotion: purpose === "hook" ? "excited" : purpose === "proof" ? "serious" : "neutral",
      pace: purpose === "hook" ? 1.05 : 1,
    },
    directorNotes: `Keep on-screen text minimal; let the ${LAYOUT_FOR[purpose] ?? "title"} layout carry the beat.`,
  };
}

interface Brief {
  idea: string;
  platform: PlatformId;
  durationSeconds: number;
  callToAction?: string;
  brandName?: string;
  tone?: string;
  hook?: string;
}

export class MockDirectorLLM implements DirectorLLM {
  readonly id: string;
  readonly label: string;
  private calls = 0;

  constructor(private readonly options: MockOptions = {}) {
    this.id = options.id ?? "mock";
    this.label = options.label ?? "Offline director (mock)";
  }

  async complete(request: {
    task: string;
    system: string;
    messages: DirectorMessage[];
  }): Promise<DirectorCompletion> {
    this.calls++;
    if (this.options.failWith) throw this.options.failWith;
    const first = request.messages[0];
    const prompt = first ? directorMessageText(first.content) : "";
    if (this.calls <= (this.options.invalidResponses ?? 0)) {
      return this.wrap(prompt, `Sure! Here is the plan: {"concepts": [ {"title": 42 }`);
    }
    const task = /^TASK: (\w+)/m.exec(request.system)?.[1] ?? request.task;
    const input = JSON.parse(/INPUT:\n([\s\S]*?)\n\n/.exec(prompt + "\n\n")?.[1] ?? "{}") as Record<
      string,
      unknown
    >;
    return this.wrap(prompt, JSON.stringify(this.answer(task, input)));
  }

  private wrap(prompt: string, text: string): DirectorCompletion {
    return {
      text,
      model: "mock-director-1",
      inputTokens: Math.ceil(prompt.length / 4),
      outputTokens: Math.ceil(text.length / 4),
    };
  }

  private answer(task: string, input: Record<string, unknown>): unknown {
    const brief = input.brief as Brief;
    const t = topicOf(brief.idea);
    const variant = Number(input.variant ?? 0);

    switch (task) {
      case "concepts": {
        const count = Number(input.count ?? 3);
        return {
          concepts: Array.from({ length: count }, (_, k) => {
            const a = ANGLES[(k + variant) % ANGLES.length]!;
            return {
              title: a.title(t),
              logline: `A ${brief.durationSeconds}-second ${PLATFORM_PRESETS[brief.platform].name} video about ${t}, built for ${brief.platform === "linkedin" ? "professionals" : "curious viewers"}.`,
              angle: a.angle,
              tone: a.tone,
              hooks: [0, 1, 2].map((j) => {
                const style = HOOK_ORDER[(k + j + variant) % HOOK_ORDER.length]!;
                return { style, text: HOOKS[style]!(t) };
              }),
            };
          }),
        };
      }
      case "hook": {
        const current = String(input.currentHook ?? "");
        for (let k = 0; k < HOOK_ORDER.length; k++) {
          const style = HOOK_ORDER[(variant + k) % HOOK_ORDER.length]!;
          const text = HOOKS[style]!(t);
          if (text !== current) return { style, text };
        }
        return { style: "curiosity", text: `Here's a better way to think about ${t}.` };
      }
      case "variations": {
        const concept = input.concept as { hook: string };
        return {
          variations: (input.platforms as { platform: PlatformId }[]).map(({ platform }) => {
            const p = PLATFORM_PRESETS[platform];
            const vertical = p.aspect === "9:16";
            return {
              platform,
              hook: vertical
                ? `Stop scrolling: ${concept.hook.replace(/\.$/, "")}`
                : platform === "linkedin"
                  ? `A lesson on ${t}: ${concept.hook}`
                  : concept.hook,
              durationSeconds: p.defaultSeconds,
              caption: `${title(t)} — the short version. #${t.replace(/\s+/g, "")}`,
              notes: vertical
                ? "Big captions, fast cuts, keep text above the bottom 20%."
                : "Lead with the insight; works muted.",
            };
          }),
        };
      }
      case "storyboard": {
        const hook = String(input.hook ?? "");
        const total = brief.durationSeconds;
        const purposes = PLAN.find((p) => total <= p.maxSeconds)!.purposes;
        const hookSeconds = Math.min(
          total * 0.25,
          PLATFORM_PRESETS[brief.platform].hookSeconds + 1.5,
        );
        const ctaSeconds = Math.min(5, total * 0.2);
        const middle = (total - hookSeconds - ctaSeconds) / Math.max(1, purposes.length - 2);
        const tone = (brief.tone ?? "").toLowerCase();
        return {
          title: title(t),
          palette: (["brand", "sunset", "ocean", "neon"] as const)[
            (hash(brief.idea) + variant) % 4
          ],
          music: {
            mood: /calm|gentle/.test(tone)
              ? "calm"
              : /fun|playful/.test(tone)
                ? "playful"
                : /professional|corporate/.test(tone)
                  ? "corporate"
                  : "uplifting",
            bpm: 96 + (hash(t) % 24),
          },
          cast: [
            { speaker: "Narrator", description: "Warm, clear guide voice", voiceStyle: "female" },
            { speaker: "Expert", description: "Grounded expert with evidence", voiceStyle: "male" },
          ],
          scenes: purposes.map((purpose, i) =>
            sceneFor(
              purpose,
              t,
              Math.round(
                (i === 0 ? hookSeconds : i === purposes.length - 1 ? ctaSeconds : middle) * 10,
              ) / 10,
              i,
              { ...brief, hook },
              variant,
            ),
          ),
        };
      }
      case "scene": {
        const board = input.storyboard as {
          scenes: { purpose: string; durationSeconds: number; narration: unknown }[];
        };
        const index = Number(input.sceneIndex ?? 0);
        const old = board.scenes[index]!;
        const instruction = String(input.instruction ?? "").toLowerCase();
        const seconds = /short|quick|faster/.test(instruction)
          ? Math.max(2, old.durationSeconds * 0.7)
          : old.durationSeconds;
        const fresh = sceneFor(
          old.purpose,
          t,
          Math.round(seconds * 10) / 10,
          index,
          brief,
          variant + 1,
        );
        const prefixes = ["Here's the shift:", "The key:", "Think about it:", "In short:"];
        if (!fresh.visual.headline.includes(":"))
          fresh.visual.headline =
            `${prefixes[variant % prefixes.length]} ${fresh.visual.headline}`.slice(0, 120);
        if (/stat|number|data/.test(instruction)) {
          fresh.visual.layout = "stat";
          fresh.visual.stat = { value: `${3 + (variant % 7)}x`, label: "more impact" };
        }
        return fresh;
      }
      case "narration": {
        const scene = input.scene as {
          durationSeconds: number;
          narration?: { speaker: string; text: string } | null;
          visual: { headline: string };
        };
        const speakers = (input.speakers as string[]) ?? ["Narrator"];
        const instruction = String(input.instruction ?? "").toLowerCase();
        const openers = ["Here's the thing.", "Picture this.", "Simply put,", "Remember this:"];
        const base = scene.narration?.text ?? scene.visual.headline;
        let text = `${openers[variant % openers.length]} ${base}`;
        const budget = Math.floor(
          scene.durationSeconds * 2.3 * (/short/.test(instruction) ? 0.6 : 1),
        );
        text = trimWords(text, Math.max(4, budget));
        const named = speakers.find((s) => instruction.includes(s.toLowerCase()));
        const energetic = /excit|energ|hype/.test(instruction);
        const calm = /calm|slow|gentle/.test(instruction);
        return {
          speaker: named ?? scene.narration?.speaker ?? speakers[0] ?? "Narrator",
          text,
          emotion: energetic ? "excited" : calm ? "calm" : "neutral",
          pace: energetic ? 1.1 : calm ? 0.9 : 1,
        };
      }
      default:
        return {};
    }
  }
}
