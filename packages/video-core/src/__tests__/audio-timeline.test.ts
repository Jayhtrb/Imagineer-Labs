import { describe, expect, it } from "vitest";
import {
  cuesFromWordTimings,
  getDuckingGain,
  getRequiredSceneDurations,
  getSpeechWindows,
  getTrackGain,
  resolveAudioTracks,
} from "../audio-timeline";
import { createDemoComposition } from "../demo";
import { assertComposition, parseComposition, type CompositionInput } from "../schema";
import { threeScenes } from "./fixtures";

const GEN = "6f1c2c3e-1111-4a2b-9c3d-1234567890ab";

function withVoice(overrides: Partial<CompositionInput> = {}) {
  return assertComposition(
    threeScenes({
      assets: {
        music: { kind: "synth", durationSeconds: 10, notes: [] },
        line1: { kind: "voice", generationId: GEN, durationMs: 500, label: "Hello" },
        sfx: { kind: "audio", src: "data:audio/wav;base64,UklGRg==" },
      },
      audio: [
        { id: "music", assetId: "music", role: "music", volume: 0.8 },
        {
          id: "vo",
          assetId: "line1",
          role: "voiceover",
          sceneId: "b",
          startFrame: 5,
          speaker: "Narrator",
          segmentId: GEN,
        },
        { id: "boom", assetId: "sfx", role: "sfx", startFrame: 60, durationInFrames: 3 },
      ],
      ...overrides,
    }),
  );
}

describe("voice-ready schema", () => {
  it("keeps older compositions valid and applies mix defaults", () => {
    const old = assertComposition(createDemoComposition());
    expect(old.audio[0]!.role).toBe("music");
    expect(old.audioMix).toEqual({
      music: 1,
      voiceover: 1,
      dialogue: 1,
      sfx: 1,
      ducking: { enabled: true, musicLevel: 0.3, fadeFrames: 6 },
    });
  });

  it("validates voice references", () => {
    const bad = parseComposition(
      threeScenes({ assets: { v: { kind: "voice", generationId: "not-a-uuid", durationMs: 10 } } }),
    );
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.errors[0]?.path).toBe("assets.v.generationId");
  });

  it("validates scene anchors and track ids", () => {
    const bad = parseComposition(
      threeScenes({
        assets: { v: { kind: "voice", generationId: GEN, durationMs: 10 } },
        audio: [
          { id: "a", assetId: "v", sceneId: "missing" },
          { id: "a", assetId: "v" },
        ],
      }),
    );
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const text = bad.errors.map((e) => e.message).join(" | ");
      expect(text).toContain('Unknown scene "missing"');
      expect(text).toContain("Duplicate audio track id");
    }
  });
});

describe("audio timeline", () => {
  const c = withVoice();
  const resolved = resolveAudioTracks(c);

  it("resolves scene-anchored tracks and natural asset lengths", () => {
    // Scene "b" starts at frame 20; voice is 0.5 s = 15 frames at 30 fps.
    expect(resolved.map((r) => [r.track.id, r.start, r.end])).toEqual([
      ["music", 0, 65],
      ["vo", 25, 40],
      ["boom", 60, 63],
    ]);
  });

  it("moves narration with its scene when earlier scenes change", () => {
    const longer = assertComposition({
      ...c,
      scenes: [{ ...c.scenes[0]!, durationInFrames: 40 }, ...c.scenes.slice(1)],
    });
    expect(resolveAudioTracks(longer)[1]).toMatchObject({ start: 35, end: 50 });
  });

  it("ducks music under speech with ramps, leaving other buses alone", () => {
    const windows = getSpeechWindows(resolved);
    expect(windows).toEqual([{ start: 25, end: 40 }]);
    expect(getDuckingGain(c, windows, 10)).toBe(1);
    expect(getDuckingGain(c, windows, 22)).toBeCloseTo(1 - 0.7 * 0.5);
    expect(getDuckingGain(c, windows, 30)).toBeCloseTo(0.3);
    expect(getTrackGain(c, resolved[0]!, 30, windows)).toBeCloseTo(0.8 * 0.3);
    expect(getTrackGain(c, resolved[1]!, 30, windows)).toBe(1);
    expect(getTrackGain(c, resolved[1]!, 45, windows)).toBe(0);

    const noDuck = withVoice({ audioMix: { voiceover: 1.5, ducking: { enabled: false } } });
    const r = resolveAudioTracks(noDuck);
    expect(getTrackGain(noDuck, r[0]!, 30)).toBeCloseTo(0.8);
    expect(getTrackGain(noDuck, r[1]!, 30)).toBe(1.5);
  });

  it("merges overlapping speech windows", () => {
    const windows = getSpeechWindows([
      { track: { role: "dialogue" } as never, start: 0, end: 10 },
      { track: { role: "voiceover" } as never, start: 5, end: 20 },
      { track: { role: "music" } as never, start: 0, end: 100 },
      { track: { role: "dialogue" } as never, start: 30, end: 40 },
    ]);
    expect(windows).toEqual([
      { start: 0, end: 20 },
      { start: 30, end: 40 },
    ]);
  });

  it("reports how long scenes must be to fit their narration", () => {
    const long = withVoice({
      assets: {
        music: { kind: "synth", durationSeconds: 1, notes: [] },
        line1: { kind: "voice", generationId: GEN, durationMs: 2000 },
        sfx: { kind: "synth", durationSeconds: 1, notes: [] },
      },
    });
    expect(getRequiredSceneDurations(long)).toEqual({ b: 65 });
  });
});

describe("subtitles from word timings", () => {
  it("groups words into readable, non-overlapping cues", () => {
    const words = [
      { text: "Welcome", startMs: 0, endMs: 400 },
      { text: "back.", startMs: 450, endMs: 800 },
      { text: "Today", startMs: 1000, endMs: 1300 },
      { text: "we", startMs: 1350, endMs: 1450 },
      { text: "build", startMs: 1500, endMs: 1800 },
      { text: "after", startMs: 3000, endMs: 3300 },
    ];
    expect(cuesFromWordTimings(words, 30, 30)).toEqual([
      { startFrame: 30, endFrame: 54, text: "Welcome back." },
      { startFrame: 60, endFrame: 84, text: "Today we build" },
      { startFrame: 120, endFrame: 129, text: "after" },
    ]);
    expect(cuesFromWordTimings(words, 0, 30, { maxChars: 8 }).map((c) => c.text)).toEqual([
      "Welcome",
      "back.",
      "Today we",
      "build",
      "after",
    ]);
  });
});
