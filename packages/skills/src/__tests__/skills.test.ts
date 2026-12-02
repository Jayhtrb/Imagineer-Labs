import { describe, expect, it } from "vitest";
import {
  MockSkillsLLM,
  PLATFORM_IDS,
  SKILL_KINDS,
  scoresSchema,
  skillContentSchema,
  skillInputSchema,
  viralityInputSchema,
  viralityOutputSchema,
} from "../index";

const BEATS_CONTENT = {
  beats: [
    { beat: "question", guidance: "Open with the viewer's problem." },
    { beat: "bold_claim", guidance: "Promise a concrete outcome." },
  ],
};

describe("skillContentSchema", () => {
  it("accepts the beat/act/template/step shapes the seeds use", () => {
    expect(skillContentSchema.safeParse(BEATS_CONTENT).success).toBe(true);
    expect(skillContentSchema.safeParse({ acts: [{ act: "Problem" }] }).success).toBe(true);
    expect(skillContentSchema.safeParse({ sceneCount: 6, transition: "hard_cut" }).success).toBe(
      true,
    );
    expect(skillContentSchema.safeParse({ steps: [{ step: "tease" }] }).success).toBe(true);
  });

  it("rejects empty and non-object content", () => {
    expect(skillContentSchema.safeParse({}).success).toBe(false);
    expect(skillContentSchema.safeParse([]).success).toBe(false);
    expect(skillContentSchema.safeParse("nope").success).toBe(false);
  });
});

describe("skillInputSchema", () => {
  it("accepts a minimal valid skill", () => {
    const parsed = skillInputSchema.safeParse({
      name: "First 3 Seconds Hook",
      kind: "hook",
      content: BEATS_CONTENT,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a bad kind and an empty name", () => {
    expect(
      skillInputSchema.safeParse({ name: "", kind: "hook", content: BEATS_CONTENT }).success,
    ).toBe(false);
    expect(
      skillInputSchema.safeParse({ name: "X", kind: "nonsense", content: BEATS_CONTENT }).success,
    ).toBe(false);
  });

  it("accepts all declared kinds and platforms", () => {
    for (const kind of SKILL_KINDS) {
      expect(skillInputSchema.safeParse({ name: "s", kind, content: { a: 1 } }).success).toBe(true);
    }
    for (const platform of PLATFORM_IDS) {
      expect(
        skillInputSchema.safeParse({ name: "s", kind: "hook", platform, content: { a: 1 } })
          .success,
      ).toBe(true);
    }
  });
});

describe("viralityInputSchema", () => {
  it("accepts a wrapped text object", () => {
    expect(
      viralityInputSchema.safeParse({ targetType: "hook", content: { text: "hi" } }).success,
    ).toBe(true);
  });

  it("rejects empty content and a bad target type", () => {
    expect(viralityInputSchema.safeParse({ targetType: "hook", content: {} }).success).toBe(false);
    expect(
      viralityInputSchema.safeParse({ targetType: "article", content: { text: "hi" } }).success,
    ).toBe(false);
  });
});

describe("scoresSchema", () => {
  it("accepts values in range", () => {
    expect(
      scoresSchema.safeParse({
        hookStrength: 0,
        retention: 100,
        clarity: 50,
        platformFit: 50,
        overall: 50,
      }).success,
    ).toBe(true);
  });

  it("rejects out-of-range scores", () => {
    expect(
      scoresSchema.safeParse({
        hookStrength: 101,
        retention: 50,
        clarity: 50,
        platformFit: 50,
        overall: 50,
      }).success,
    ).toBe(false);
    expect(
      scoresSchema.safeParse({
        hookStrength: -1,
        retention: 50,
        clarity: 50,
        platformFit: 50,
        overall: 50,
      }).success,
    ).toBe(false);
  });
});

describe("MockSkillsLLM", () => {
  it("returns deterministic JSON that parses as viralityOutputSchema", async () => {
    const llm = new MockSkillsLLM();
    expect(llm.id).toBe("mock-skills-1");
    const completion = await llm.complete();
    const parsed = viralityOutputSchema.safeParse(JSON.parse(completion.text));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.scores.overall).toBeGreaterThanOrEqual(0);
      expect(parsed.data.feedback.headline.length).toBeGreaterThan(0);
    }
  });
});
