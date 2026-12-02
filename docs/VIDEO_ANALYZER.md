# Video Analyzer

The Video Analyzer turns imported reference videos into reusable production
knowledge. It measures a video's structure (duration, resolution, frame rate,
audio, scene cuts) and then runs an LLM pass that extracts _insights_ (hooks,
pacing, scenes, transitions, narration, visual patterns) and _guidance_
(recommendations, reusable templates, dos and don'ts). That guidance can seed a
new AI Director session.

## Lifecycle

A reference video moves through five states:

```
uploaded → probing → probed → analyzed
                 └──────→ failed
```

1. **uploaded** — A member creates a row and receives a signed upload URL for
   the private `references` bucket. The file is PUT to that URL, then the
   upload is finalized (`upload_finalized_at`).
2. **probing** — The render worker claims the oldest finalized, `uploaded` video
   via `claim_reference_video` (service-role-only) and marks it `probing`.
3. **probed** — The worker downloads the object, runs `ffprobe`/`ffmpeg`, and
   stores the probe via `complete_reference_video_probe` (duration, width,
   height, fps, audio, scene cuts, scene spans). Any failure calls
   `fail_reference_video` and records the error.
4. **analyzed** — A member explicitly clicks **Analyze**. The server builds the
   workspace's model chain (API Hub, with the offline mock in development),
   prompts the model, validates the JSON against `analysisOutputSchema`, and
   stores `insights` + `guidance`.

Generation is strictly user-initiated: there is no automatic LLM step in the
worker or anywhere else.

## Worker probe

`services/render-worker/src/analyzer.ts` adds a second poll loop alongside the
render loop:

- `probeVideo(filePath, ffmpegPath)` runs
  `ffprobe -v error -print_format json -show_format -show_streams <file>` for
  duration/width/height/fps/audio, then best-effort scene cuts with
  `ffmpeg -vf "select='gt(scene,0.4)',showinfo"`. Every field degrades
  gracefully: fps/duration fall back to the format block, and scene-detection
  failures leave cuts/scenes empty.
- `processNextReference(db, config, log)` claims one video, downloads its
  `storage_path`, probes it, and completes or fails it. It never throws and
  always cleans its temp directory.
- `runAnalyzer(db, config, log, signal)` polls on `pollIntervalMs`, mirroring
  `runWorker`.

The probe loop is gated by `RENDER_PROBE_REFERENCES` (default `true`) in the
worker config, so the same process can run renders, probes, or both.

## LLM analysis

`apps/web/src/lib/analyzer/service.ts` reuses the Director's model chain and
structured-output helper:

```ts
const llms = await buildModelChain(db, workspaceId, deps, {
  mock: () => new MockAnalyzerLLM(),
});
const result = await runStructured(llms, {
  task: "analyzer.creative",
  system: systemPrompt,
  prompt: buildPrompt({ name, description, probe }),
  schema: analysisOutputSchema,
});
```

Usage is recorded inside the Director's API Hub adapter, so the analyzer does
not double-count. The schema lives in `packages/analyzer` (`@imagineer/analyzer`)
along with the prompt and the offline `MockAnalyzerLLM`.

## Seeding the AI Director

After analysis, the detail page shows a **Use in Director** button. It maps the
video's guidance (plus its name, description, duration, tone and first hook) to
a Director brief via `guidanceToDirectorBrief` and calls `createSession`. The
new session is pre-filled and lands on `/director/<sessionId>`; nothing is
generated until the user directs it.

## Security

- **Private storage** — The `references` bucket is private (not public). Members
  can read their own workspace folder and upload only to the exact
  `storage_path` a pending `reference_videos` row expects.
- **Row-level security** — Viewers read, members insert/update, admins delete.
  The workspace is always taken from the server session, never the client.
- **Worker RPCs** — `claim_reference_video`, `complete_reference_video_probe`
  and `fail_reference_video` are `security definer` and granted to
  `service_role` only. The worker enforces tenant isolation by only ever
  downloading the `storage_path` recorded on the claimed row.

See `supabase/rls-tests/analyzer_rls.sql` for the executable isolation,
permission and storage-scoping assertions.
