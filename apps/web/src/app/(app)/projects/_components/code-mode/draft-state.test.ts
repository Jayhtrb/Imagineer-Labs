import { formatJson } from "@imagineer/code-mode";
import {
  assertComposition,
  createDemoComposition,
  setSceneDurations,
  type Composition,
} from "@imagineer/video-core";
import { describe, expect, it } from "vitest";
import {
  analyze,
  applyProposal,
  discardDraft,
  initDraft,
  isDirty,
  keepMine,
  markSaved,
  mergeIncoming,
  receiveSaved,
  revertToValid,
  saveLabel,
  setText,
  switchScope,
  type DraftState,
  type SavedVersion,
} from "./draft-state";

const demo = () => assertComposition(createDemoComposition());

function saved(revision: number, composition: Composition, source = "code"): SavedVersion {
  return {
    revision,
    composition,
    specText: formatJson(composition),
    lastChangeSource: source,
    lastChangeSummary: null,
  };
}

/** Edits the draft's current scope as parsed JSON (like typing in the editor). */
function edit(state: DraftState, mutate: (value: Record<string, unknown>) => void): DraftState {
  const value = JSON.parse(state.text) as Record<string, unknown>;
  mutate(value);
  return setText(state, formatJson(value));
}

const titleText = (c: Composition) => (c.scenes[0]!.layers[6] as { text: string }).text;

describe("Creative Mode ↔ Code Mode synchronisation", () => {
  it("adopts a Creative Mode save silently when the code draft is clean", () => {
    const base = demo();
    let state = initDraft(saved(1, base));
    const creative = setSceneDurations(base, { intro: 6 });
    state = receiveSaved(state, saved(2, creative, "creative"), analyze(state));
    expect(state.baseRevision).toBe(2);
    expect(state.incoming).toBeNull();
    expect(JSON.parse(state.text).scenes[0].durationInFrames).toBe(180);
    expect(isDirty(state, analyze(state))).toBe(false);
  });

  it("never overwrites unsaved code: queues the new revision and merges both changes", () => {
    const base = demo();
    let state = initDraft(saved(1, base));
    state = edit(state, (c) => {
      (c.scenes as { layers: { text?: string }[] }[])[0]!.layers[6]!.text = "Typed in Code Mode";
    });
    const creative = setSceneDurations(base, { shapes: 5 });
    state = receiveSaved(state, saved(2, creative, "creative"), analyze(state));
    // Still my text; the new revision waits.
    expect(state.incoming?.revision).toBe(2);
    expect(titleText(analyze(state).composition!)).toBe("Typed in Code Mode");

    const merged = mergeIncoming(state, analyze(state));
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    const result = analyze(merged.state).composition!;
    expect(merged.state.baseRevision).toBe(2);
    expect(titleText(result)).toBe("Typed in Code Mode");
    expect(result.scenes[1]!.durationInFrames).toBe(150);
    expect(merged.conflicts).toEqual([]);
    expect(isDirty(merged.state, analyze(merged.state))).toBe(true);
  });

  it("reports values changed on both sides and keeps the saved one by default", () => {
    const base = demo();
    let state = initDraft(saved(1, base));
    state = edit(state, (c) => {
      c.name = "Code name";
    });
    const theirs = { ...base, name: "Creative name" };
    state = receiveSaved(state, saved(2, theirs, "creative"), analyze(state));
    const merged = mergeIncoming(state, analyze(state));
    expect(merged.ok && merged.conflicts.map((c) => c.path)).toEqual(["name"]);
    expect(merged.ok && analyze(merged.state).composition!.name).toBe("Creative name");
    const mine = mergeIncoming(state, analyze(state), "mine");
    expect(mine.ok && analyze(mine.state).composition!.name).toBe("Code name");
  });

  it("can keep my version (explicit overwrite) or discard it", () => {
    const base = demo();
    let state = initDraft(saved(1, base));
    state = edit(state, (c) => {
      c.name = "Mine";
    });
    state = receiveSaved(state, saved(2, { ...base, fps: 60 }), analyze(state));
    const kept = keepMine(state, analyze(state));
    expect(kept.baseRevision).toBe(2);
    expect(kept.incoming).toBeNull();
    expect(analyze(kept).composition!.fps).toBe(30);
    const discarded = discardDraft(state);
    expect(discarded.baseRevision).toBe(2);
    expect(analyze(discarded).composition!.fps).toBe(60);
    expect(isDirty(discarded, analyze(discarded))).toBe(false);
  });

  it("keeps edits typed while a save was in flight as unsaved", () => {
    const base = demo();
    let state = edit(initDraft(saved(1, base)), (c) => {
      c.name = "Sent";
    });
    const sent = analyze(state).composition!;
    state = edit(state, (c) => {
      c.name = "Typed during save";
    });
    state = markSaved(state, sent, 2);
    expect(state.base?.name).toBe("Sent");
    expect(isDirty(state, analyze(state))).toBe(true);
  });

  it("ignores its own save arriving back from the server", () => {
    const base = demo();
    let state = edit(initDraft(saved(1, base)), (c) => {
      c.name = "Saved from code";
    });
    state = markSaved(state, analyze(state).composition!, 2);
    const echoed = analyze(state).composition!;
    const after = receiveSaved(state, saved(2, echoed), analyze(state));
    expect(after).toBe(state);
    expect(isDirty(after, analyze(after))).toBe(false);
  });
});

describe("invalid code and recovery", () => {
  it("blocks merging and scope switches while the draft is broken, and reverts to the last valid version", () => {
    const base = demo();
    let state = initDraft(saved(1, base));
    const good = edit(state, (c) => {
      c.name = "Good edit";
    });
    const lastValid = analyze(good).composition!;
    state = setText(good, good.text.replace('"fps": 30', '"fps": "fast"'));
    const analysis = analyze(state);
    expect(analysis.ok).toBe(false);
    expect(switchScope(state, analysis, { kind: "scene", sceneId: "intro" }).ok).toBe(false);

    state = receiveSaved(state, saved(2, { ...base, fps: 60 }), analysis);
    expect(mergeIncoming(state, analyze(state))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Fix the errors/),
    });

    const reverted = revertToValid(state, lastValid);
    expect(analyze(reverted).ok).toBe(true);
    expect(analyze(reverted).composition!.name).toBe("Good edit");
  });

  it("keeps scene-scoped edits when switching scope", () => {
    const base = demo();
    let state = initDraft(saved(1, base));
    const s = switchScope(state, analyze(state), { kind: "scene", sceneId: "shapes" });
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    state = edit(s.state, (scene) => {
      scene.durationInFrames = 77;
    });
    const back = switchScope(state, analyze(state), { kind: "composition" });
    expect(back.ok && analyze(back.state).composition!.scenes[1]!.durationInFrames).toBe(77);
  });
});

describe("AI and script proposals", () => {
  it("applies a proposal to an unchanged draft and labels the save", () => {
    const base = demo();
    const state = initDraft(saved(1, base));
    const proposal = structuredClone(base);
    proposal.scenes[0]!.layers[6]!.enter = {
      type: "pop",
      durationInFrames: 18,
      easing: "easeOutBack",
      distance: 80,
    };
    const r = applyProposal(state, analyze(state), {
      composition: proposal,
      requestedFrom: base,
      source: "ai_assistant",
      summary: "Make the title bounce",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(analyze(r.state).composition!.scenes[0]!.layers[6]!.enter?.type).toBe("pop");
    expect(saveLabel(r.state)).toEqual({
      source: "ai_assistant",
      summary: "Make the title bounce",
    });
    // Typing afterwards makes it a manual code change.
    const typed = edit(r.state, (c) => {
      c.name = "Tweaked";
    });
    expect(saveLabel(typed).source).toBe("code");
  });

  it("merges a proposal into a draft the user kept editing, keeping the user's newer edits", () => {
    const base = demo();
    let state = initDraft(saved(1, base));
    const proposal = structuredClone(base);
    proposal.scenes[0]!.layers[6]!.enter = {
      type: "pop",
      durationInFrames: 18,
      easing: "easeOutBack",
      distance: 80,
    };
    proposal.name = "AI name";
    // The user typed while the assistant was thinking.
    state = edit(state, (c) => {
      c.name = "My name";
    });
    const r = applyProposal(state, analyze(state), {
      composition: proposal,
      requestedFrom: base,
      source: "ai_assistant",
      summary: "x",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const result = analyze(r.state).composition!;
    expect(result.name).toBe("My name");
    expect(result.scenes[0]!.layers[6]!.enter?.type).toBe("pop");
    expect(r.conflicts.map((c) => c.path)).toEqual(["name"]);
  });
});
