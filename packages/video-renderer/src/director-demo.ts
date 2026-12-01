/**
 * End-to-end AI Director demo, fully offline (no API keys, no network):
 *   idea → concepts → platform variations → storyboard → targeted regeneration
 *   → cast & voices → review → validated composition → narration (Voice Engine)
 *   → MP4 (Video Engine).
 *
 *   pnpm director:demo [--out out/director-demo.mp4]
 *
 * Uses the offline mock director and mock voices. With real API Hub
 * connections the same workflow runs in the app at /director.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  addConcepts,
  briefSchema,
  buildComposition,
  generateConcepts,
  generateStoryboard,
  generateVariations,
  MockDirectorLLM,
  newDocument,
  regenerateNarration,
  regenerateScene,
  replaceNarration,
  replaceScene,
  reviewDocument,
  selectedConcept,
  selectHook,
  setCastVoice,
  setStoryboard,
} from "@imagineer/director";
import {
  assertComposition,
  cuesFromWordTimings,
  getCompositionDuration,
  getRequiredSceneDurations,
  resolveAudioTracks,
  toWebVtt,
  type Composition,
} from "@imagineer/video-core";
import { MockVoiceProvider } from "@imagineer/voice";
import { renderStill, renderVideo } from "./render";

const { values } = parseArgs({
  options: { out: { type: "string", default: "out/director-demo.mp4" } },
});
const out = resolve(process.env.INIT_CWD ?? process.cwd(), values.out!);
const log = (step: string, detail = "") => console.log(`▸ ${step}${detail ? ` — ${detail}` : ""}`);

const director = [new MockDirectorLLM()];
const brief = briefSchema.parse({
  idea: "Show how small product teams ship faster by running a 15-minute demo every Friday.",
  platform: "youtube",
  durationSeconds: 40,
  tone: "confident and warm",
  audience: "startup founders and product leads",
  callToAction: "Start your first Friday demo",
  brandName: "Imagineer Labs",
});

// 1. Concepts & hooks
let doc = newDocument(brief);
const concepts = await generateConcepts(director, brief);
doc = addConcepts(doc, concepts.concepts);
doc = selectHook(doc, "c2", "h2");
const { concept, hook } = selectedConcept(doc)!;
log("Concepts", concepts.concepts.map((c) => `"${c.title}"`).join(", "));
log("Chosen hook", `"${hook.text}" (${hook.style})`);

// 2. Platform variations (kept for later; this demo renders the YouTube cut)
const variations = await generateVariations(director, brief, concept, hook, ["tiktok", "linkedin"]);
doc = { ...doc, variations: variations.variations };
log(
  "Variations",
  variations.variations
    .map((v) => `${v.platform}: "${v.hook}" (${v.durationSeconds}s)`)
    .join(" | "),
);

// 3. Storyboard
const sb = await generateStoryboard(director, brief, concept, hook);
doc = setStoryboard(doc, sb.storyboard, sb.cast);
log(
  "Storyboard",
  `${sb.storyboard.scenes.length} scenes · ${sb.storyboard.palette} palette · ${sb.storyboard.music.mood} music`,
);

// 4. Iterate: regenerate one scene and one narration line, leaving the rest untouched
const scene = await regenerateScene(director, brief, doc.storyboard!, "s3", "Lead with a stat");
doc = replaceScene(doc, scene.scene);
const line = await regenerateNarration(
  director,
  brief,
  doc.storyboard!,
  "s2",
  doc.cast.map((c) => c.speaker),
  "calm and slower",
);
doc = replaceNarration(doc, "s2", line.narration);
log(
  "Regenerated",
  `scene s3 → ${scene.scene.visual.layout} layout; narration s2 → "${line.narration.text}"`,
);

// 5. Cast voices (Voice Engine mock voices)
doc = setCastVoice(doc, "Narrator", {
  connectionId: "mock",
  voiceId: "mock-aria",
  voiceName: "Aria (mock)",
});
doc = setCastVoice(doc, "Expert", {
  connectionId: "mock",
  voiceId: "mock-bram",
  voiceName: "Bram (mock)",
});

// 6. Review (the approval gate)
const review = reviewDocument(doc);
log(
  "Review",
  `${review.totalSeconds.toFixed(1)}s, ${review.narrationWords} words, can approve: ${review.canApprove}`,
);
for (const issue of review.issues)
  console.log(`    ${issue.level}: ${issue.sceneId ? `${issue.sceneId} ` : ""}${issue.message}`);
if (!review.canApprove) throw new Error("Review found blocking errors.");

// 7. Approved → compile to a validated video-core composition (720p for a quick render)
const built = buildComposition(doc, { scale: 2 / 3 });
if (!built.validation.success) throw new Error(JSON.stringify(built.validation.errors));
let composition: Composition = built.validation.composition;
log(
  "Composition",
  `${composition.width}×${composition.height} @ ${composition.fps}fps, ${composition.scenes.length} scenes, validated against schema v${composition.schemaVersion}`,
);

// 8. Narration through the Voice Engine (mock voices), placed per scene with word-timed subtitles
const voices = new MockVoiceProvider();
const castVoice = new Map(doc.cast.map((c) => [c.speaker, c.voice!]));
for (const item of built.narration) {
  const voice = castVoice.get(item.speaker);
  if (!voice) continue;
  const speech = await voices.synthesize(
    {},
    {
      text: item.text,
      voiceId: voice.voiceId,
      settings: { emotion: item.emotion, speed: item.pace },
    },
  );
  const assetId = `vo-${item.sceneId}`;
  composition = {
    ...composition,
    assets: {
      ...composition.assets,
      [assetId]: {
        kind: "audio",
        src: `data:audio/wav;base64,${Buffer.from(speech.audio).toString("base64")}`,
      },
    },
    audio: [
      ...composition.audio,
      {
        id: assetId,
        assetId,
        role: item.speaker === "Narrator" ? "voiceover" : "dialogue",
        sceneId: item.sceneId,
        startFrame: Math.round(composition.fps * 0.25),
        durationInFrames: Math.ceil((speech.durationMs / 1000) * composition.fps),
        speaker: item.speaker,
        trimStartSeconds: 0,
        volume: 1,
        fadeInFrames: 0,
        fadeOutFrames: 0,
      },
    ],
  };
  const track = resolveAudioTracks(composition).find((t) => t.track.id === assetId)!;
  composition = {
    ...composition,
    subtitles: [
      ...composition.subtitles.filter(
        (c) => c.endFrame <= track.start || c.startFrame >= track.end,
      ),
      ...cuesFromWordTimings(speech.words, track.start, composition.fps),
    ].sort((a, b) => a.startFrame - b.startFrame),
  };
}
const required = getRequiredSceneDurations(composition);
composition = assertComposition({
  ...composition,
  scenes: composition.scenes.map((s) =>
    required[s.id] && s.durationInFrames < required[s.id]! + 8
      ? { ...s, durationInFrames: required[s.id]! + 8 }
      : s,
  ),
});
log(
  "Narration",
  `${built.narration.length} lines voiced by ${doc.cast.map((c) => `${c.speaker} (${c.voice?.voiceName})`).join(", ")}`,
);

// 9. Render (in the app this only happens when the user clicks "Render MP4")
await mkdir(dirname(out), { recursive: true });
await writeFile(out.replace(/\.mp4$/, ".creative.json"), JSON.stringify(doc, null, 2));
await writeFile(
  out.replace(/\.mp4$/, ".composition.json"),
  JSON.stringify(
    {
      ...composition,
      assets: Object.fromEntries(
        Object.entries(composition.assets).map(([k, a]) => [
          k,
          a.kind === "audio" || a.kind === "image" ? { ...a, src: `${a.src.slice(0, 48)}…` } : a,
        ]),
      ),
    },
    null,
    2,
  ),
);
await writeFile(out.replace(/\.mp4$/, ".vtt"), toWebVtt(composition));
await writeFile(
  out.replace(/\.mp4$/, "-poster.png"),
  await renderStill({ composition, frame: Math.floor(getCompositionDuration(composition) * 0.1) }),
);
let last = -1;
const result = await renderVideo({
  composition,
  output: out,
  onProgress: ({ progress }) => {
    const pct = Math.floor(progress * 10) * 10;
    if (pct !== last) process.stdout.write(`${(last = pct)}% `);
  },
});
console.log(
  `\n✔ Rendered ${result.frames} frames (${result.durationSeconds.toFixed(1)}s) in ${(result.renderMs / 1000).toFixed(1)}s → ${out}`,
);
