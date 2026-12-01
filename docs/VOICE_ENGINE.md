# Voice Engine

Provider-agnostic text-to-speech for narration and dialogue. **Foundation only:** abstraction,
storage, timeline integration and a minimal narration panel — not a full voice editor. No voice
model is trained or hosted here.

## Architecture

```
            ┌──────────────────────── @imagineer/voice ───────────────────────┐
            │ VoiceProvider interface · capabilities · settings normalisation │
            │ word timing · errors                                            │
            │  ├─ ElevenLabsVoiceProvider     (API Hub provider: elevenlabs)  │
            │  ├─ OpenAISpeechProvider        (openai / openai_compatible →    │
            │  │                               self-hosted & local servers)   │
            │  └─ MockVoiceProvider           (offline, free, deterministic)  │
            └──────────────────────────────▲──────────────────────────────────┘
                                           │ SpeechResult = WAV + duration + word timings
 apps/web lib/voice/service.ts ────────────┘
   unlockConnection() (API Hub: AES-GCM key, RLS, SSRF re-check) → synthesize
   → storage `voice/<ws>/<segment>/<take>.wav` → voice_generations (take history)
   → placeTakeOnComposition(): voice asset + scene-anchored track + subtitles
                                           │
 video-core: `voice` asset · track roles · audioMix/ducking · resolveAudioTracks
 video-react Player  ◀── signed URLs        render-worker ── tenant-checked resolver
```

The video editor and renderer only ever see **WAV takes referenced by id**. Providers can be
added, swapped or removed without touching compositions or the render pipeline.

## Provider interface (`packages/voice/src/types.ts`)

```ts
interface VoiceProvider {
  id: "elevenlabs" | "openai_speech" | "mock";
  capabilities(modelId?): VoiceCapabilities; // what the UI should offer
  listModels(ctx);
  listVoices(ctx);
  previewVoice(ctx, voice); // public sample URL or a short clip
  synthesize(ctx, request): Promise<SpeechResult>;
}
```

- **Requests** carry text, voice, model, language, provider-neutral settings (`stability`,
  `similarity`, `style`, `speakerBoost`, `speed`, `emotion`, `delivery`, `seed`) and optional
  neighbouring text for prosody continuity.
- **`normalizeSettings`** keeps only what a provider/model supports, clamps ranges and returns
  human-readable **warnings** (stored on the take and shown in the UI).
- **Results** are always PCM **WAV** with exact `durationMs`, sample rate, billable characters,
  word timings (`provider` or `estimated`) and the applied settings.
- **Errors** are `VoiceError` with codes `invalid_key`, `quota_exceeded`, `rate_limited`,
  `unreachable`, `invalid_request`, `voice_not_found`, `unsupported`, `error` and a `retryable`
  flag. Provider bodies are redacted before mapping.

### Capability matrix

|                                | ElevenLabs (v2/turbo/flash) | ElevenLabs v3          | OpenAI `gpt-4o-mini-tts` | OpenAI `tts-1` / self-hosted | Mock                  |
| ------------------------------ | --------------------------- | ---------------------- | ------------------------ | ---------------------------- | --------------------- |
| Stability / similarity / style | ✓ / ✓ / ✓                   | stability (0, 0.5, 1)  | –                        | –                            | stability (simulated) |
| Speed                          | 0.7–1.2                     | –                      | 0.25–4                   | 0.25–4                       | 0.5–2                 |
| Emotion                        | –                           | audio tags `[excited]` | via instructions         | –                            | simulated             |
| Free-text delivery             | –                           | –                      | ✓                        | –                            | –                     |
| Language parameter             | turbo/flash v2.5            | ✓                      | auto-detect              | auto-detect                  | ✓                     |
| Word timestamps                | ✓ (exact)                   | ✓ (exact)              | estimated                | estimated                    | ✓ (exact)             |
| Previews                       | free library samples        | free library samples   | synthesized              | synthesized                  | synthesized           |

### Providers

- **ElevenLabs** — `POST /v1/text-to-speech/{voice}/with-timestamps?output_format=pcm_24000`
  (24 kHz PCM is available on all plans) with `xi-api-key`; voices from `GET /v2/voices`
  (paginated, with preview URLs and verified languages); models from `GET /v1/models`. Implemented
  against the documented API and covered by request-shape tests; **not yet exercised with a paid
  key** (the fake-key path is verified end-to-end against the live API).
- **OpenAI-compatible speech** — `POST {base}/audio/speech`. With an `openai` connection it uses
  OpenAI; with a **Custom endpoint** connection it talks to any compatible self-hosted/local
  server (e.g. Kokoro-FastAPI, LocalAI, openedai-speech). Voices come from `GET {base}/audio/voices`
  when available. Self-hosted servers must return WAV (`response_format: "wav"`).
- **Mock** — offline and free; deterministic speech-like tones with exact word timings, four
  voices, and an error hook (`[[mock:error:quota_exceeded]]` in the script) for testing failures.
  Enabled outside production; set `VOICE_MOCK_PROVIDER=true` to enable it in production
  (e.g. staging), or `false` to hide it in development.

### Adding a provider

1. Implement `VoiceProvider` in `packages/voice/src/providers/`.
2. If it needs credentials, add (or reuse) an API Hub provider with `capabilities: ["voice"]` in
   `packages/providers/src/catalog.ts` (+ enum migration), then map it in
   `packages/voice/src/registry.ts`.
3. Add `voice_provider` to `private.valid_voice_provider()` in a migration.
4. Tests with a fake `fetch`. Nothing in the editor, schema or renderer changes.

**Local voice models later:** expose them through an OpenAI-compatible `/audio/speech` server and
add a Custom endpoint connection (`API_HUB_ALLOW_PRIVATE_ENDPOINTS=true` only for local dev), or
write a dedicated adapter if the model needs a different protocol.

## Security

- Keys live only in the API Hub (AES-256-GCM, server-side key ring). The voice service calls
  `unlockConnection()` — the same RLS-checked, SSRF-guarded path the API Hub uses — and passes
  the key to the provider for one request. Nothing returned to the browser contains key material.
- Characters and segments reference connections with **composite foreign keys**, so a workspace
  can never use another workspace's connection.
- Voice previews in the browser are public library sample URLs or short synthesized clips.

## Data model (`20261204000100_voice_engine.sql`)

| Table                | Purpose                                                                                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `voice_characters`   | Project cast: name → provider, connection, voice id, model, language, settings                                                                                                         |
| `narration_segments` | Script lines on a composition/scene (`voiceover`/`dialogue`), character or own voice, selected take                                                                                    |
| `voice_generations`  | **Immutable takes**: snapshot of script, provider, connection, model, voice, language and settings, plus audio path, duration, sample rate, characters, word timings, warnings, errors |
| Storage `voice`      | Private WAV/MP3, `<workspace>/<segment>/<take>.wav`; members can upload only to a _generating_ take's own path                                                                         |

RPCs: `start_voice_generation` (role + connection checks, max 5 concurrent per workspace),
`complete_voice_generation` (path must match the take; selects it), `fail_voice_generation`,
`select_voice_generation` (switch takes). Removing an API Hub connection keeps characters and
audio; the next generation asks for a new voice.

TTS usage is recorded in the API Hub ledger as `voice.tts` with `unit = "characters"` (mock
generations are free and not recorded). Prices in `api_model_pricing` can be per character.

## Video engine integration

Additive to composition schema v1 (existing compositions remain valid):

- **`voice` asset** — `{ kind: "voice", generationId, durationMs, label }`. Renderers resolve it
  to WAV bytes _inside the composition's workspace_ (the worker rejects foreign takes permanently).
- **Audio tracks** gain `role` (`music` · `voiceover` · `dialogue` · `sfx`), `sceneId`
  (scene-anchored `startFrame` — narration follows scene edits), `speaker` and `segmentId`.
  Track length defaults to the asset's natural duration.
- **`audioMix`** — per-role bus levels and **ducking** (music lowered under speech with ramps).
  The Player and the ffmpeg mixer share `resolveAudioTracks` / `getTrackGain`, so preview and
  export mix identically.
- **Helpers** — `getRequiredSceneDurations` (fit scenes to narration),
  `cuesFromWordTimings` (subtitles from word timings).

`placeTakeOnComposition` adds a segment's take as a scene-anchored track, optionally extends the
scene and replaces overlapping subtitles. Re-placing after regeneration swaps the audio but keeps
the editor's timing.

## What's intentionally not built yet

- A full voice/dialogue editor (timeline drag, per-word editing, waveform display).
- Background/async generation jobs (generation is synchronous in a server action today; the
  take table already models `generating` → `succeeded`/`failed` for a future queue).
- Voice cloning/design, speech-to-speech, sound-effect generation, local model hosting.
- Automatic re-generation when a script changes (regenerate is explicit).
