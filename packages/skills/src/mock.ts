import type { DirectorCompletion, DirectorLLM } from "@imagineer/director";
import { viralityOutputSchema, type ViralityOutput } from "./schemas";

const OUTPUT: ViralityOutput = viralityOutputSchema.parse({
  scores: { hookStrength: 82, retention: 74, clarity: 88, platformFit: 70, overall: 79 },
  feedback: {
    strengths: [
      "The problem is stated in the viewer's own words.",
      "The promised payoff is specific enough to earn a re-watch.",
    ],
    weaknesses: [
      "The opening could land faster inside the platform's hook window.",
      "The call to action is not a concrete next step.",
    ],
    suggestions: [
      "Move the boldest claim into the very first sentence.",
      "End on a partial reveal so the loop stays open.",
      "Add one concrete, low-friction next action.",
    ],
    improvedVersion:
      "Open with the single most surprising claim, deliver one clear solution, then close on a specific next step.",
    headline: "Strong message — tighten the first two seconds and the CTA.",
  },
});

/**
 * Offline stand-in for the Virality Lab. Produces a deterministic, valid
 * `viralityOutputSchema` result without any network or cost. Used in
 * development and tests; quality comes from real models in the API Hub.
 */
export class MockSkillsLLM implements DirectorLLM {
  readonly id = "mock-skills-1";
  readonly label = "Offline Virality Lab";

  async complete(): Promise<DirectorCompletion> {
    return {
      text: JSON.stringify(OUTPUT),
      model: this.label,
      inputTokens: 0,
      outputTokens: 0,
    };
  }
}
