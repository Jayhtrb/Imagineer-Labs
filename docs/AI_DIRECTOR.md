# AI Director

The AI Director turns an idea into a reviewed, approved, **code-driven** video. It writes
_structured creative documents_ (concepts, hooks, scripts, storyboards, narration) with whichever
language models the workspace has connected through the [API Hub](API_HUB.md), then compiles the
approved storyboard deterministically into a [composition spec](VIDEO_ENGINE.md) that the existing
Video Engine previews and renders, with narration produced by the existing
[Voice Engine](VOICE_ENGINE.md).

It does **not** use AI video-generation APIs, never renders automatically, and keeps everything it
generates editable.

```
idea + format ─▶ concepts & hooks ─▶ platform variations
                       │
                       ▼
                 storyboard (scenes: visual direction, layout, animation, transition, timing,
                       │             narration: speaker · emotion · pace)
                       ▼
                 cast → voices (Voice Engine)
                       ▼
                 review checklist + live preview ── edit / regenerate any piece (new version)
                       ▼
                 approve (explicit confirmation)
                       ▼
     compileStoryboard ─▶ parseComposition (schema v1) ─▶ video_compositions
                       ▼
     narration segments generated + placed on the timeline (Voice Engine)
                       ▼
     composition page ─ user clicks “Render MP4” ─▶ render queue ─▶ worker ─▶ MP4
```

## Where things live

| Piece                                                | Location                                                              |
| ---------------------------------------------------- | --------------------------------------------------------------------- |
| Schemas, presets, prompts, operations                | `packages/director/src/{schemas,presets,prompts,operations}.ts`       |
| Structured output + model fallback                   | `packages/director/src/llm.ts` (`runStructured`)                      |
| Offline director (deterministic mock LLM)            | `packages/director/src/mock.ts`                                       |
| Review checks and pure document edits                | `packages/director/src/review.ts`                                     |
| Storyboard → composition compiler                    | `packages/director/src/compile.ts`, `style.ts`                        |
| Chat adapters (OpenAI-compatible, Anthropic, Gemini) | `packages/providers/src/adapters/*` (`chat()`)                        |
| Server orchestration (sessions, models, approval)    | `apps/web/src/lib/director/service.ts`                                |
| Server actions                                       | `apps/web/src/app/(app)/director/actions.ts`                          |
| UI                                                   | `apps/web/src/app/(app)/director/**`                                  |
| Database                                             | `supabase/migrations/20261205000000_ai_director.sql`                  |
| Offline end-to-end demo                              | `packages/video-renderer/src/director-demo.ts` (`pnpm director:demo`) |

## The creative document

A session's state is one JSON **creative document** (`creativeDocumentSchema`, `docVersion: 1`):

- `brief` — idea, platform, aspect ratio, target seconds, tone, audience, language, CTA, brand.
- `concepts[]` — title, logline, angle, and 3 `hooks[]` (style + text); `selectedConceptId`,
  `selectedHookId`.
- `variations[]` — per-platform adaptations of the selected concept (platform, aspect, seconds,
  hook rewrite, guidance). Applying one rewrites the brief's format and refits the storyboard.
- `storyboard` — palette, music mood/BPM and `scenes[]`. Each scene has a purpose, duration,
  layout (`title · statement · bullets · stat · split · steps · cta`), headline/body/items,
  visual direction (layout, headline, subtext, items or stat, background style), animation (entrance, emphasis),
  transition into the next scene, narration (`speaker`, `text`, `emotion`, `pace` 0.7–1.3) and
  director notes.
- `cast[]` — every narration speaker and the Voice Engine voice assigned to it
  (connection + voice id + model).

LLM output is parsed with **lenient** zod schemas: text is trimmed and clipped, unknown enum
values fall back to safe defaults, numbers are clamped. Anything that still fails validation is
sent back to the model once with the validation errors ("repair round"); if it still fails, the
next model in the chain is tried. Nothing unvalidated is ever stored.

### Platform presets

`PLATFORM_PRESETS` (YouTube, YouTube Shorts, TikTok, Instagram Reels, Instagram feed, LinkedIn,
X, custom) set default aspect ratio, fps, min/max/default duration, hook length, safe area,
pacing and writing guidance. Aspect ratios: 16:9, 9:16, 1:1, 4:5. Durations are free within the
preset's range; `fitStoryboardToDuration` rescales scenes when the target changes.

## Models, credentials and fallback

The Director talks to models only through the `DirectorLLM` interface. In the web app each entry is
an **API Hub connection + model**:

- Credentials are decrypted server-side per call (`unlockConnection`); keys never reach the
  browser or the prompt.
- The call goes through the provider adapter's `chat()` (JSON mode where the provider supports it).
- Usage is recorded in `api_usage_events` as `director.<task>` (tokens, cost estimate,
  success/failure) for every attempt, including failed ones.

**Model chain.** Admins set an ordered chain of up to 5 models per workspace
(`director_settings`). Without one, the chain is built automatically from healthy LLM connections
(connections marked `invalid_key` are skipped), followed by the offline director when enabled.
If a model errors, times out or returns invalid JSON after the repair round, the next one runs. The
UI reports which model produced each version and which ones failed first.

**Offline director.** `MockDirectorLLM` is a deterministic, free "model" that produces sensible
concepts, storyboards and narration without any API key. It is enabled by default outside
production; control it with `DIRECTOR_MOCK_PROVIDER=true|false`. It powers local development, the
demo and the tests.

## Iterative editing and history

Every change creates a new **immutable version** (`director_versions`) — nothing is overwritten:

| Operation                                       | What it does                                                  |
| ----------------------------------------------- | ------------------------------------------------------------- |
| `generate_concepts`                             | Adds concepts (first one auto-selected)                       |
| `select_hook` / `edit_hook` / `regenerate_hook` | Pick, hand-edit or regenerate one hook                        |
| `generate_variations` / `apply_variation`       | Platform variations; apply one to the storyboard              |
| `generate_storyboard`                           | Full scene-by-scene storyboard + cast                         |
| `update_scene`                                  | Creative Mode edit of any scene field                         |
| `regenerate_scene`                              | Regenerate one scene (optional instruction); others untouched |
| `regenerate_narration`                          | Rewrite one narration line (optional instruction)             |
| `set_voice`                                     | Assign a Voice Engine voice to a speaker                      |
| `update_brief` / `fit_duration`                 | Change format/duration; optionally refit scenes               |
| `restore`                                       | Copy any earlier version forward as the new current version   |

Writes use **optimistic concurrency**: each form carries the version it was based on, and
`append_director_version` rejects the write (SQLSTATE 40001) if someone else changed the session
first. The UI then asks the user to reload instead of silently overwriting their teammate's work.
Editing an approved session reopens it as a draft; the earlier approval and composition remain.

## Review and approval

`reviewDocument` produces a checklist before approval: missing concept/hook/storyboard, scenes
with no narration or headline, narration too long for its scene (the compiler will extend the
scene), speakers without a voice (they will be skipped), and total duration versus the platform
range. Blocking issues disable approval. The review step shows a live preview of the compiled
composition in the browser Player.

Approval requires an explicit confirmation checkbox. `approveAndBuild` then:

1. Compiles the storyboard (`compileStoryboard`) and validates it with the Video Engine's
   `parseComposition`. An invalid spec is never stored.
2. Creates the composition in the session's project (`createCompositionFromSpec`).
3. For every narration line whose speaker has a voice: creates a narration segment, generates the
   take through the Voice Engine (optional) and places it on the timeline. Failures are reported,
   not fatal.
4. Marks the version approved (`approve_director_version`, current version only, same-workspace
   composition only).

**It never enqueues a render.** The user lands on the composition page, which states that nothing
has been rendered yet, and renders with the normal **Render MP4** button.

## The compiler

`compileStoryboard(brief, storyboard)` is pure and deterministic:

- Resolves width/height/fps from the platform preset and aspect ratio.
- Lays out each scene with one of 7 layouts, sized to the frame (portrait layouts stack and centre
  content; landscape lists are centred blocks), with text fitting and wrapping.
- Maps entrances/emphasis to Video Engine animations (typewriter, slide, scale, pulse, …) and
  transitions to engine transitions, clamped to the previous scene's length.
- Generates procedural SVG artwork per scene from the palette (no image-generation API) and a mood
  soundtrack using the engine's synth audio.
- Extends scenes whose narration is longer than the scene and adds estimated subtitles.

Because compiled output is ordinary composition JSON, it remains editable afterwards in the
composition editor (Creative Mode or [Code Mode](CODE_MODE.md)).

## Security and tenancy

- `director_sessions`, `director_versions`, `director_settings` are workspace-scoped with RLS;
  composite foreign keys keep sessions, versions, projects and compositions in the same workspace.
- Versions are insert-only through `SECURITY DEFINER` RPCs that check workspace role
  (`private.require_workspace_role`); clients can update only a session's `title`.
- Viewers can read; members and above can generate, edit and approve; only admins change the
  model chain. `supabase/rls-tests/director_rls.sql` covers cross-tenant access, role checks,
  concurrency and approval rules.
- Prompts contain only the brief and creative content — never credentials.

## Running it

```bash
pnpm director:demo         # offline: idea → concepts → storyboard → narration → MP4 in out/
```

Writes `out/director-demo.mp4` plus the creative document, composition JSON, WebVTT subtitles and
a poster frame. In the app, open **AI Director** in the sidebar, create a new video idea and work
through the three steps.

## Limitations

- Generation is synchronous inside server actions (typically seconds); there is no background job
  queue or streaming of partial output yet.
- Visuals are typographic layouts + procedural artwork. The Director stores no image prompt; the
  [Visual Asset Studio](VISUAL_ASSETS.md) derives image prompts from each scene's visual direction
  (foundation only so far — no UI or live image providers yet).
- Narration length is estimated from word count before audio exists; the real take length is
  applied when placed on the timeline.
- Approved compositions are edited afterwards in Creative Mode or [Code Mode](CODE_MODE.md).
- Prompt quality was tuned against the offline director and schema tests; real-model output
  quality depends on the model chosen.
