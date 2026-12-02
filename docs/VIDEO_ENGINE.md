# Programmatic Video Engine

Phase 3 foundation: compositions described as data, previewed live in the browser, rendered to
MP4 by workers. **No AI video-generation APIs are used.** The [AI Director](AI_DIRECTOR.md) writes
composition specs for this engine; it never generates video pixels.
Why we built it ourselves instead of using Remotion: [ADR 0001](decisions/0001-video-rendering-engine.md).

## Architecture

```
 @imagineer/video-core      schema · timeline · easing · transitions · subtitles · synth audio
          │ (pure TS, no rendering deps)
          ▼
 @imagineer/video-react     <CompositionFrame> (SVG) · <Player> (browser preview)
          │                               │
          ▼                               ▼
 @imagineer/video-renderer          apps/web (Next.js)
 React SSR → SVG → resvg → RGBA     Projects → Compositions → live preview,
 → ffmpeg (H.264 + AAC + mov_text)  settings, JSON code editor, render queue UI
          ▲                               │ request_render_job()
          │                               ▼
 services/render-worker  ◀── claim_render_job() ── Supabase (render_jobs, video_compositions)
 uploads MP4/PNG/VTT ──────────────────────────▶ Storage bucket `renders/<workspace_id>/…`
```

The browser preview and the server renderer draw **the same React SVG components**, so the
exported MP4 matches the preview (given the same fonts — the app self-hosts Inter, the renderer
bundles it).

## Composition schema (v1)

Defined with zod in `packages/video-core/src/schema.ts`. Highlights:

| Concept      | Fields                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Composition  | `schemaVersion: 1`, `name`, `width`/`height` (even, ≤ 3840×2160), `fps` (1–60), `background`, `scenes[]`, `assets{}`, `audio[]`, `subtitles[]`, `subtitleStyle`                                                           |
| Scene        | `id`, `durationInFrames`, `background`, `transitionIn` (`fade` · `slide` · `wipe` · `zoom`, overlaps the previous scene), `layers[]`                                                                                      |
| Layer (all)  | `from`, `durationInFrames`, `x`, `y`, `anchorX/Y`, `rotation`, `scale`, `opacity`, `blur`, `enter`/`exit` presets, `animations[]` (keyframes with easing)                                                                 |
| `text`       | `text` (`\n` for lines), `fontSize`, `fontWeight` 400–800, `fill`, `align`, `lineHeight`, `letterSpacing`, `typewriterFrames`, `shadow`                                                                                   |
| `shape`      | `rect` · `ellipse` · `polygon` · `line`, `width`, `height`, `fill`, `stroke`, `cornerRadius`, `points`, `drawFrames`                                                                                                      |
| `image`      | `assetId`, `width`, `height`, `fit` (`cover`/`contain`/`fill`), `cornerRadius`                                                                                                                                            |
| Fills        | hex/rgb(a) colour, or `linear`/`radial` gradient                                                                                                                                                                          |
| Assets       | `image` (data URI or https), `library_image` (asset library id + pinned SHA-256, see [VISUAL_ASSETS.md](VISUAL_ASSETS.md)), `audio` (data URI or https), `synth` (notes → generated WAV), `voice` (stored TTS take by id) |
| Audio tracks | `role` (music/voiceover/dialogue/sfx), `sceneId` (scene-anchored), `startFrame`, `trimStartSeconds`, `durationInFrames` (defaults to the asset length), `volume`, fades, `speaker`, `segmentId`                           |
| Audio mix    | `audioMix`: per-role levels + music ducking under speech (see [VOICE_ENGINE.md](VOICE_ENGINE.md))                                                                                                                         |
| Subtitles    | `startFrame`/`endFrame`/`text`; burned in (optional) **and** exported as a soft track + WebVTT                                                                                                                            |

Limits live in `LIMITS` (10 min, 200 scenes, 100 layers per scene, 2 MB spec) and are mirrored
by database checks.

Editors use transforms in `transform.ts`: `retimeComposition` (change fps, keep seconds),
`resizeComposition` (scale design to a new canvas), `setSceneDurations`.

## Rendering pipeline

`renderVideo()` in `packages/video-renderer`:

1. validates the spec (`assertComposition`) and inlines image assets (data URIs only, or
   downloads from `RENDER_ASSET_HOSTS`, size-limited; redirects refused). `library_image`
   assets are loaded through the `resolveLibraryImage` policy hook and re-hashed against the
   SHA-256 pinned in the spec before they're used,
2. synthesizes/decodes audio tracks to temp files and writes subtitles as SRT,
3. for each frame: `renderToStaticMarkup(<CompositionFrame>)` → resvg (bundled Inter, no system
   fonts) → RGBA → ffmpeg stdin with back-pressure,
4. ffmpeg mixes audio (`atrim`, `afade`, `adelay`, `amix`) and writes H.264 yuv420p + AAC + a
   `mov_text` subtitle track with `+faststart`.

It supports progress callbacks and cancellation (`AbortSignal`). `renderStill()` produces PNG
posters.

```bash
pnpm render:demo                       # out/demo.mp4 (+ .vtt, -poster.png), 1280×720 @ 30fps
pnpm render:demo --width 1920 --height 1080 --fps 60 --out out/demo-1080p60.mp4
```

Requires `ffmpeg` on `PATH` (or `FFMPEG_PATH`) with libx264.

## Persistence & render queue

Migration `supabase/migrations/20261203000000_video_engine.sql`:

- **`video_compositions`** — spec (jsonb) + denormalised width/height/fps/duration; belongs to a
  `projects` row in the **same workspace** (composite FK). Members create/edit, creators or
  admins delete, viewers read.
- **`render_jobs`** — each job **snapshots** the spec, so later edits never change a queued or
  finished render. Users can only `request_render_job()` (max 3 active per workspace) and
  `cancel_render_job()`.
- **Worker RPCs (service role only):** `claim_render_job` (`FOR UPDATE SKIP LOCKED`, reclaims
  stale jobs, fails after 3 attempts), `update_render_job_progress` (heartbeat; returns `false`
  when canceled), `complete_render_job` (output must be under the job's workspace folder),
  `fail_render_job` (optional retry).
- **Storage bucket `renders`** (private, 1 GB/object, mp4/png/vtt). Members can read objects
  under their workspace folder; only the worker writes. Downloads go through
  `/renders/<jobId>/download?kind=mp4|poster|subtitles`, which signs a 60-second URL under the
  user's session.

### Revisions and history (Phase 5)

Migration `20261206000000_code_mode.sql` adds `video_compositions.revision`, the
`save_composition` RPC (rejects stale revisions with `40001`), immutable
`composition_checkpoints` written by a trigger before every content change, and
`restore_composition_checkpoint` (rollback as a new revision). Render jobs record
`composition_revision`. See [CODE_MODE.md](CODE_MODE.md#versioning-and-recovery).

## Render worker

`services/render-worker` — see its [README](../services/render-worker/README.md).

```bash
cp services/render-worker/.env.example services/render-worker/.env   # set the service-role key
pnpm --filter @imagineer/render-worker start
```

## The demo: “Made in code”

`createDemoComposition()` builds a ~14 s video purely from data — 5 scenes, every layer type,
all four transitions, gradients, keyframes, typewriter text, stroke drawing, a code-generated
SVG artwork, a synthesized chord-progression soundtrack, and subtitles. It scales to any
resolution and frame rate. Create it in the app (**Projects → New composition → “Made in code”
demo**) or render it locally with `pnpm render:demo`.

## Relationship to the API Hub

The engine itself calls no AI provider. The [AI Director](AI_DIRECTOR.md) generates storyboards
using API Hub connections (server-side, with usage recorded in `api_usage_events`) and compiles
them deterministically into _composition specs_, which flow through the same validation, preview
and render pipeline as hand-authored ones.

## Extending

- **New layer type:** add a zod schema to the `layerSchema` union, a `*LayerView` in
  `video-react/src/layers.tsx`, transforms in `transform.ts`, and tests. Bump `SCHEMA_VERSION`
  only for breaking changes (add a migration function for old specs).
- **New renderer:** consume `resolveFrame()` / `evaluateLayer()` from `video-core`; never change
  the schema to suit one renderer.

## Testing

| Where                                     | What                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `packages/video-core`                     | schema, timeline & transition maths, keyframes & presets, subtitles, synth/WAV, transforms, demo |
| `packages/video-react`                    | SVG output, timing, wipes, stroke drawing, unique ids, SSR, Player playback/seek                 |
| `packages/video-renderer`                 | ffmpeg args, asset policy, PNG stills, **real MP4 encodes verified with ffprobe**, cancellation  |
| `services/render-worker`                  | claim → render → upload → complete, invalid specs, cancellation, retry                           |
| `apps/web`                                | data layer, actions (roles, server-side workspace)                                               |
| `supabase/rls-tests/video_engine_rls.sql` | roles, isolation, snapshots, limits, worker lifecycle, storage policy                            |
