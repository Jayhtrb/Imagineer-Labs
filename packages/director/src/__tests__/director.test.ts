import { parseComposition } from "@imagineer/video-core";
import { describe, expect, it } from "vitest";
import {
  buildComposition,
  compileStoryboard,
  estimateSpeechSeconds,
  fitText,
  wrapText,
} from "../compile";
import { DirectorError, extractJson, runStructured } from "../llm";
import { MockDirectorLLM } from "../mock";
import {
  generateConcepts,
  generateStoryboard,
  generateVariations,
  regenerateHook,
  regenerateNarration,
  regenerateScene,
} from "../operations";
import { PLATFORM_IDS, resolveFormat } from "../presets";
import { systemPrompt } from "../prompts";
import {
  addConcepts,
  applyVariation,
  ensureCast,
  fitStoryboardToDuration,
  replaceNarration,
  reviewDocument,
  selectedConcept,
  setCastVoice,
  setStoryboard,
} from "../review";
import {
  briefSchema,
  conceptsResponseSchema,
  LAYOUTS,
  newDocument,
  storyboardSchema,
  type Brief,
  type Storyboard,
} from "../schemas";

const brief: Brief = briefSchema.parse({
  idea: "Explain how small teams can ship features faster with weekly demos.",
  platform: "youtube",
  durationSeconds: 60,
  tone: "confident and warm",
  audience: "startup founders",
  callToAction: "Book a demo",
  brandName: "Imagineer Labs",
});
const director = [new MockDirectorLLM()];

describe("JSON handling", () => {
  it("extracts JSON from fences, prose and nested strings", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a":{"b":"}"}} Hope that helps.')).toEqual({ a: { b: "}" } });
    expect(() => extractJson("no json here")).toThrow(/No JSON/);
    expect(() => extractJson('{"a": [1, 2')).toThrow(/incomplete/);
  });

  it("repairs invalid output with one follow-up round", async () => {
    const llm = new MockDirectorLLM({ invalidResponses: 1 });
    const result = await runStructured([llm], {
      task: "concepts",
      system: systemPrompt("concepts", brief),
      prompt: `INPUT:\n${JSON.stringify({ brief, count: 2, variant: 0 })}\n\nx`,
      schema: conceptsResponseSchema,
    });
    expect(result.attempts).toEqual([expect.objectContaining({ ok: true, repaired: true })]);
    expect(result.value.concepts).toHaveLength(2);
  });

  it("falls back to the next model when one fails, recording each attempt", async () => {
    const broken = new MockDirectorLLM({
      failWith: new Error("The provider rejected this API key."),
      label: "Primary",
    });
    const result = await generateConcepts(
      [broken, new MockDirectorLLM({ label: "Backup" })],
      brief,
    );
    expect(result.llm).toBe("Backup");
    expect(result.attempts.map((a) => [a.llm, a.ok])).toEqual([
      ["Primary", false],
      ["Backup", true],
    ]);
    expect(result.attempts[0]!.error).toMatch(/rejected/);
  });

  it("reports every attempt when all models fail", async () => {
    const error = await generateConcepts(
      [
        new MockDirectorLLM({ failWith: new Error("down") }),
        new MockDirectorLLM({ invalidResponses: 99 }),
      ],
      brief,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DirectorError);
    expect((error as DirectorError).attempts).toHaveLength(2);
    await expect(generateConcepts([], brief)).rejects.toThrow(/No AI model/);
  });

  it("tolerates sloppy model output (extra fields, long text, unknown enums)", () => {
    const parsed = storyboardSchema.safeParse({
      title: "x".repeat(300),
      palette: "rainbow",
      music: { mood: "epic", bpm: 999 },
      extra: true,
      scenes: [
        {
          id: "s1",
          title: "Hook",
          purpose: "teaser",
          durationSeconds: "4",
          visual: { layout: "carousel", headline: "  A   headline ", background: "video" },
          animation: { entrance: "explode", emphasis: "shake" },
          transition: { type: "iris" },
          narration: { speaker: "Narrator", text: "Hi", emotion: "ecstatic", pace: 3 },
        },
      ],
    });
    expect(parsed.success).toBe(true);
    const s = parsed.data!;
    expect(s.title).toHaveLength(100);
    expect([s.palette, s.music.mood, s.music.bpm]).toEqual(["brand", "uplifting", 160]);
    expect(s.scenes[0]).toMatchObject({
      purpose: "other",
      durationSeconds: 4,
      visual: { layout: "title", headline: "A headline", background: "gradient" },
    });
    expect(s.scenes[0]!.narration).toMatchObject({ emotion: "neutral", pace: 1.3 });
  });
});

describe("operations (offline director)", () => {
  it("generates concepts with hooks and stable ids", async () => {
    const { concepts } = await generateConcepts(director, brief);
    expect(concepts.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(concepts[0]!.hooks.map((h) => h.id)).toEqual(["h1", "h2", "h3"]);
    const more = await generateConcepts(director, brief, concepts, { variant: 1, count: 2 });
    expect(more.concepts.map((c) => c.id)).toEqual(["c4", "c5"]);
  });

  it("regenerates a single hook, keeping its id", async () => {
    const { concepts } = await generateConcepts(director, brief);
    const c = concepts[0]!;
    const { hook } = await regenerateHook(director, brief, c, "h1", "Make it a question");
    expect(hook.id).toBe("h1");
    expect(hook.text).not.toBe(c.hooks[0]!.text);
  });

  it("creates platform variations inside each platform's limits", async () => {
    const { concepts } = await generateConcepts(director, brief);
    const { variations } = await generateVariations(
      director,
      brief,
      concepts[0]!,
      concepts[0]!.hooks[0]!,
      ["tiktok", "linkedin"],
    );
    expect(variations.map((v) => [v.platform, v.id, v.conceptId])).toEqual([
      ["tiktok", "v1", "c1"],
      ["linkedin", "v2", "c1"],
    ]);
    expect(variations[0]!.durationSeconds).toBeLessThanOrEqual(180);
  });

  it("builds a storyboard with speakers, sized to the target", async () => {
    const { concepts } = await generateConcepts(director, brief);
    const { storyboard, cast } = await generateStoryboard(
      director,
      brief,
      concepts[0]!,
      concepts[0]!.hooks[0]!,
    );
    expect(storyboard.scenes.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
    expect(storyboard.scenes[0]!.visual.headline).toBe(concepts[0]!.hooks[0]!.text);
    const total = storyboard.scenes.reduce((s, sc) => s + sc.durationSeconds, 0);
    expect(total).toBeGreaterThan(55);
    expect(total).toBeLessThan(65);
    expect(cast.map((c) => c.speaker)).toEqual(["Narrator", "Expert"]);
  });

  it("regenerates one scene or one narration line without touching others", async () => {
    const { concepts } = await generateConcepts(director, brief);
    const { storyboard } = await generateStoryboard(
      director,
      brief,
      concepts[0]!,
      concepts[0]!.hooks[0]!,
    );
    const { scene } = await regenerateScene(
      director,
      brief,
      storyboard,
      "s3",
      "Make it shorter and use a stat",
    );
    expect(scene.id).toBe("s3");
    expect(scene.visual.layout).toBe("stat");
    expect(scene.durationSeconds).toBeLessThan(storyboard.scenes[2]!.durationSeconds);

    const { narration } = await regenerateNarration(
      director,
      brief,
      storyboard,
      "s2",
      ["Narrator", "Expert"],
      "more energetic, read by the expert",
    );
    expect(narration).toMatchObject({ speaker: "Expert", emotion: "excited", pace: 1.1 });
  });
});

function fullStoryboard(): Storyboard {
  return storyboardSchema.parse({
    title: "Every layout",
    palette: "brand",
    music: { mood: "uplifting", bpm: 100 },
    scenes: LAYOUTS.map((layout, i) => ({
      id: `s${i + 1}`,
      title: layout,
      purpose: "other",
      durationSeconds: 4,
      visual: {
        layout,
        headline:
          i === 2
            ? "A deliberately long headline that has to wrap across several lines to fit the frame"
            : `The ${layout} layout`,
        subtext: "Supporting line",
        items: ["First point", "Second point", "Third point"],
        stat: { value: "73%", label: "of viewers watch muted" },
        background: (["solid", "gradient", "radial", "glow"] as const)[i % 4],
      },
      animation: {
        entrance: (["fade", "slide", "pop", "zoom", "blur", "typewriter"] as const)[i % 6],
        emphasis: (["none", "pulse", "float", "draw"] as const)[i % 4],
      },
      transition: {
        type: (["cut", "fade", "slide", "wipe", "zoom"] as const)[i % 5],
        direction: "left",
        durationSeconds: 0.5,
      },
      narration:
        i % 2
          ? {
              speaker: i === 3 ? "Expert" : "Narrator",
              text: "A short spoken line for this scene.",
              emotion: "neutral",
              pace: 1,
            }
          : null,
    })),
  });
}

describe("compiler", () => {
  it.each(PLATFORM_IDS)("produces a valid composition for %s", (platform) => {
    const b = briefSchema.parse({ ...brief, platform });
    const { composition } = compileStoryboard(b, fullStoryboard());
    const result = parseComposition(composition);
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    const { width, height } = resolveFormat(platform);
    expect([result.composition.width, result.composition.height]).toEqual([width, height]);
  });

  it.each(["16:9", "9:16", "1:1", "4:5"] as const)("supports aspect override %s", (aspect) => {
    const result = parseComposition(
      compileStoryboard(briefSchema.parse({ ...brief, aspect }), fullStoryboard()).composition,
    );
    expect(result.success).toBe(true);
  });

  it("keeps layers inside the canvas", () => {
    for (const platform of ["youtube", "tiktok", "linkedin"] as const) {
      const { composition } = compileStoryboard(
        briefSchema.parse({ ...brief, platform }),
        fullStoryboard(),
      );
      for (const scene of composition.scenes) {
        for (const layer of scene.layers ?? []) {
          if (layer.id.startsWith("glow")) continue;
          expect(layer.x, `${platform}/${scene.id}/${layer.id}`).toBeGreaterThanOrEqual(0);
          expect(layer.x).toBeLessThanOrEqual(composition.width);
          expect(layer.y, `${platform}/${scene.id}/${layer.id}`).toBeGreaterThanOrEqual(0);
          expect(layer.y).toBeLessThanOrEqual(composition.height);
        }
      }
    }
  });

  it("maps direction to engine features: transitions, music, artwork, narration plan, subtitles", () => {
    const { composition, narration } = compileStoryboard(brief, fullStoryboard());
    const c = parseComposition(composition);
    if (!c.success) throw new Error("invalid");
    expect(c.composition.scenes[0]!.transitionIn).toBeUndefined();
    expect(c.composition.scenes[1]!.transitionIn?.type).toBe("fade");
    expect(c.composition.scenes[5]!.transitionIn).toBeUndefined(); // cut
    expect(c.composition.assets.music?.kind).toBe("synth");
    expect(c.composition.audio[0]).toMatchObject({ role: "music" });
    expect(Object.values(c.composition.assets).some((a) => a.kind === "image")).toBe(true);
    expect(narration.map((n) => [n.sceneId, n.speaker])).toEqual([
      ["s2", "Narrator"],
      ["s4", "Expert"],
      ["s6", "Narrator"],
    ]);
    expect(c.composition.subtitles.length).toBeGreaterThan(0);
    // Scene 6 uses the typewriter entrance (on a "steps" layout).
    expect(c.composition.scenes[5]!.layers.find((l) => l.id === "headline")).toMatchObject({
      typewriterFrames: expect.any(Number),
    });
    expect(c.composition.scenes[4]!.layers.find((l) => l.id === "headline")).not.toHaveProperty(
      "typewriterFrames",
    );
  });

  it("extends scenes whose narration would not fit", () => {
    const sb = fullStoryboard();
    sb.scenes[1]!.narration = {
      speaker: "Narrator",
      text: "word ".repeat(30).trim(),
      emotion: "calm",
      pace: 1,
    };
    const { extended, composition } = compileStoryboard(brief, sb);
    expect(extended.s2).toBeGreaterThan(8);
    expect(composition.scenes[1]!.durationInFrames).toBeGreaterThan(12 * 30);
    expect(
      compileStoryboard(brief, sb, { fitNarration: false }).composition.scenes[1]!.durationInFrames,
    ).toBe(120);
  });

  it("omits music for mood none", () => {
    const sb = { ...fullStoryboard(), music: { mood: "none" as const, bpm: 90 } };
    expect(compileStoryboard(brief, sb).composition.audio).toEqual([]);
  });

  it("wraps and fits text", () => {
    expect(wrapText("one two three four five", 9)).toEqual(["one two", "three", "four five"]);
    const fitted = fitText("a ".repeat(200), 1000, 100, 3);
    expect(fitted.lines).toBeGreaterThan(0);
    expect(fitted.fontSize).toBeLessThan(100);
    expect(estimateSpeechSeconds({ text: "one two three four five", pace: 1 })).toBeCloseTo(2.4);
    expect(estimateSpeechSeconds(null)).toBe(0);
  });
});

describe("documents, review and variations", () => {
  async function storyboardDoc() {
    let doc = newDocument(brief);
    const { concepts } = await generateConcepts(director, brief);
    doc = addConcepts(doc, concepts);
    const sel = selectedConcept(doc)!;
    const { storyboard, cast } = await generateStoryboard(director, brief, sel.concept, sel.hook);
    return setStoryboard(doc, storyboard, cast);
  }

  it("auto-selects the first concept and hook", async () => {
    const doc = await storyboardDoc();
    expect([doc.selectedConceptId, doc.selectedHookId]).toEqual(["c1", "h1"]);
  });

  it("builds a valid composition and flags missing voices before approval", async () => {
    const doc = await storyboardDoc();
    const built = buildComposition(doc);
    expect(built.validation.success).toBe(true);
    const review = reviewDocument(doc);
    expect(review.canApprove).toBe(true);
    expect(review.speakers.sort()).toEqual(["Expert", "Narrator"]);
    expect(review.issues.filter((i) => /No voice chosen/.test(i.message))).toHaveLength(2);

    const voiced = setCastVoice(
      setCastVoice(doc, "Narrator", { connectionId: "mock", voiceId: "mock-aria" }),
      "Expert",
      { connectionId: "mock", voiceId: "mock-bram" },
    );
    expect(reviewDocument(voiced).issues.some((i) => /No voice chosen/.test(i.message))).toBe(
      false,
    );
  });

  it("keeps chosen voices when the storyboard is regenerated, and adds new speakers to the cast", async () => {
    const doc = setCastVoice(await storyboardDoc(), "Narrator", {
      connectionId: "mock",
      voiceId: "mock-aria",
    });
    const again = setStoryboard(doc, doc.storyboard!, [
      { speaker: "Narrator", description: undefined, voiceStyle: "female" },
    ]);
    expect(again.cast[0]!.voice?.voiceId).toBe("mock-aria");
    const withGuest = replaceNarration(doc, "s1", {
      speaker: "Guest",
      text: "Hello!",
      emotion: "happy",
      pace: 1,
    });
    expect(ensureCast(withGuest).cast.map((c) => c.speaker)).toContain("Guest");
  });

  it("blocks approval without a storyboard", () => {
    expect(reviewDocument(newDocument(brief))).toMatchObject({ canApprove: false });
  });

  it("applies a platform variation: format, duration and hook", async () => {
    const doc = await storyboardDoc();
    const next = applyVariation(doc, {
      id: "v1",
      conceptId: "c1",
      platform: "tiktok",
      hook: "Stop scrolling: ship faster.",
      durationSeconds: 30,
      caption: undefined,
      notes: undefined,
    });
    expect(next.brief).toMatchObject({ platform: "tiktok", durationSeconds: 30 });
    expect(next.storyboard!.scenes[0]!.visual.headline).toBe("Stop scrolling: ship faster.");
    const { composition, validation } = buildComposition(next);
    expect(validation.success).toBe(true);
    expect([composition.width, composition.height]).toEqual([1080, 1920]);
    const sum = next.storyboard!.scenes.reduce((s, sc) => s + sc.durationSeconds, 0);
    expect(sum).toBeGreaterThan(27);
    expect(sum).toBeLessThan(33);
  });

  it("fits storyboards to a duration with a per-scene minimum", () => {
    const fitted = fitStoryboardToDuration(fullStoryboard(), 7);
    expect(fitted.scenes.every((s) => s.durationSeconds >= 1.5)).toBe(true);
  });

  it("puts the task and platform rules in the system prompt", () => {
    const sys = systemPrompt(
      "storyboard",
      briefSchema.parse({ ...brief, platform: "tiktok", language: "es" }),
    );
    expect(sys.split("\n")[0]).toBe("TASK: storyboard");
    expect(sys).toMatch(/TikTok/);
    expect(sys).toMatch(/language "es"/);
    expect(sys).toMatch(/Never plan stock footage/);
  });
});
