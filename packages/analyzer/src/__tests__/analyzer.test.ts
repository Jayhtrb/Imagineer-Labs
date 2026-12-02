import { describe, expect, it } from "vitest";
import { MockAnalyzerLLM } from "../mock";
import { buildPrompt, systemPrompt } from "../prompts";
import { analysisOutputSchema, guidanceSchema, insightsSchema, probeSchema } from "../schemas";

const validProbe = {
  durationSeconds: 12.5,
  width: 1920,
  height: 1080,
  fps: 30,
  hasAudio: true,
  cuts: [{ at: 1.2, strength: 0.6 }, { at: 5.0 }],
  scenes: [
    { start: 0, end: 5 },
    { start: 5, end: 12.5 },
  ],
};

const validInsights = {
  hooks: [{ type: "question", description: "A hook", timestamp: 0 }],
  pacing: { overall: "Steady", cutsPerMinute: 8, notes: "Good rhythm" },
  scenes: [{ index: 0, start: 0, end: 5, summary: "Opener", purpose: "hook" }],
  transitions: [{ type: "cut", notes: "Fast" }],
  narration: { tone: "warm", style: "second person", observations: "Clear" },
  visualPatterns: [{ pattern: "title-card", description: "Bold text" }],
};

const validGuidance = {
  recommendations: ["Open strong"],
  templates: [{ name: "Hook → CTA", description: "Short loop" }],
  dos: ["Keep it simple"],
  donts: ["Don't bury the hook"],
};

describe("analyzer schemas", () => {
  it("accepts a valid probe", () => {
    expect(probeSchema.safeParse(validProbe).success).toBe(true);
  });

  it("rejects a probe with negative dimensions", () => {
    expect(probeSchema.safeParse({ ...validProbe, width: -1 }).success).toBe(false);
  });

  it("rejects a probe with non-integer width", () => {
    expect(probeSchema.safeParse({ ...validProbe, width: 1.5 }).success).toBe(false);
  });

  it("accepts valid insights", () => {
    expect(insightsSchema.safeParse(validInsights).success).toBe(true);
  });

  it("rejects insights missing pacing", () => {
    const rest = { ...validInsights } as Record<string, unknown>;
    delete rest.pacing;
    expect(insightsSchema.safeParse(rest).success).toBe(false);
  });

  it("accepts valid guidance", () => {
    expect(guidanceSchema.safeParse(validGuidance).success).toBe(true);
  });

  it("rejects guidance whose templates are not objects", () => {
    expect(guidanceSchema.safeParse({ ...validGuidance, templates: ["nope"] }).success).toBe(false);
  });

  it("parses the mock analyzer's JSON as a full analysis", () => {
    const parsed = analysisOutputSchema.safeParse({
      insights: validInsights,
      guidance: validGuidance,
    });
    expect(parsed.success).toBe(true);
  });
});

describe("analyzer prompts", () => {
  it("renders probe metrics into the prompt", () => {
    const prompt = buildPrompt({ name: "Demo", probe: validProbe });
    expect(prompt).toContain("Demo");
    expect(prompt).toContain("1920x1080");
    expect(prompt).toContain("30 fps");
    expect(prompt).toContain("Audio: present");
    expect(systemPrompt).toContain("JSON");
  });

  it("degrades gracefully when the probe is missing", () => {
    const prompt = buildPrompt({ name: "Demo" });
    expect(prompt).toContain("Duration: unknown");
    expect(prompt).toContain("none detected");
  });
});

describe("MockAnalyzerLLM", () => {
  it("returns valid analysisOutputSchema JSON", async () => {
    const llm = new MockAnalyzerLLM();
    const completion = await llm.complete({
      task: "analyzer.creative",
      system: systemPrompt,
      messages: [{ role: "user", content: "analyze this" }],
    });
    expect(llm.id).toBe("mock-analyzer-1");
    const parsed = analysisOutputSchema.safeParse(JSON.parse(completion.text));
    expect(parsed.success).toBe(true);
  });
});
