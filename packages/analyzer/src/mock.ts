import type { DirectorCompletion, DirectorLLM, DirectorMessage } from "@imagineer/director";
import type { AnalysisOutput } from "./schemas";

/**
 * Offline analyzer for development, tests and demos. Returns deterministic,
 * valid `analysisOutputSchema` JSON without any network or cost. It is a
 * stand-in for a real model, not a creative engine.
 */

const SAMPLE: AnalysisOutput = {
  insights: {
    hooks: [
      {
        type: "question",
        description: "What if your next video opened with a question instead of a title card?",
        timestamp: 0,
      },
      {
        type: "bold_claim",
        description: "Most reference videos bury their best idea thirty seconds in.",
        timestamp: 4.2,
      },
    ],
    pacing: {
      overall: "Steady, with a punchy opening and a clean escalation.",
      cutsPerMinute: 12,
      notes: "The first five seconds hold attention; the middle could trim one beat.",
    },
    scenes: [
      { index: 0, start: 0, end: 6, summary: "Cold open that names the problem.", purpose: "hook" },
      { index: 1, start: 6, end: 18, summary: "The core insight and proof.", purpose: "insight" },
      { index: 2, start: 18, end: 24, summary: "Recap and call to action.", purpose: "cta" },
    ],
    transitions: [
      { type: "cut", notes: "Hard cuts keep the opening fast." },
      { type: "fade", notes: "A short fade eases into the call to action." },
    ],
    narration: {
      tone: "confident and warm",
      style: "Second-person, plain language, one idea per sentence.",
      observations: "The narrator leads with the problem and lands the payoff clearly.",
    },
    visualPatterns: [
      {
        pattern: "title-card hook",
        description: "Bold text on a clean background for the first two seconds.",
      },
      { pattern: "stat emphasis", description: "Numbers appear as large, single stats." },
    ],
  },
  guidance: {
    recommendations: [
      "Open with the strongest hook in the first three seconds.",
      "Keep one idea per scene and use hard cuts for momentum.",
      "End with a single, specific call to action.",
    ],
    templates: [
      {
        name: "Problem → insight → payoff",
        description: "A three-beat structure that works for explainers.",
      },
      { name: "Hook → proof → CTA", description: "A shorter loop for social clips." },
    ],
    dos: ["Use a question or bold claim up front.", "Keep narration conversational."],
    donts: [
      "Don't bury the hook after the title card.",
      "Don't stack more than one stat per scene.",
    ],
  },
};

export class MockAnalyzerLLM implements DirectorLLM {
  readonly id = "mock-analyzer-1";
  readonly label = "Offline analyzer (mock)";

  async complete(request: {
    task: string;
    system: string;
    messages: DirectorMessage[];
    temperature?: number;
    maxTokens?: number;
  }): Promise<DirectorCompletion> {
    const text = JSON.stringify(SAMPLE);
    const prompt = request.messages.map((m) => m.content).join("\n");
    return {
      text,
      model: "mock-analyzer-1",
      inputTokens: Math.ceil((prompt.length + request.system.length) / 4),
      outputTokens: Math.ceil(text.length / 4),
    };
  }
}
