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
            │  ├─ SarvamVoiceProvider         (API Hub provider: sarvam)      │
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

|                                | ElevenLabs (v2/turbo/flash) | ElevenLabs v3          | OpenAI `gpt-4o-mini-tts` | OpenAI `tts-1` / self-hosted | Sarvam Bulbul v4 Flash / v3           | Mock                  |
| ------------------------------ | --------------------------- | ---------------------- | ------------------------ | ---------------------------- | ------------------------------------- | --------------------- |
| Stability / similarity / style | ✓ / ✓ / ✓                   | stability (0, 0.5, 1)  | –                        | –                            | –                                     | stability (simulated) |
| Speed                          | 0.7–1.2                     | –                      | 0.25–4                   | 0.25–4                       | pace 0.5–2                            | 0.5–2                 |
| Pitch / loudness / temperature | –                           | –                      | –                        | –                            | −0.5–0.5 / 0.1–2.5 / 0.01–1           | –                     |
| Emotion                        | –                           | audio tags `[excited]` | via instructions         | –                            | – (pick a persona style on v4 Flash)  | simulated             |
| Free-text delivery             | –                           | –                      | ✓                        | –                            | –                                     | –                     |
| Language parameter             | turbo/flash v2.5            | ✓                      | auto-detect              | auto-detect                  | ✓ required (11 Indian language codes) | ✓                     |
| Word timestamps                | ✓ (exact)                   | ✓ (exact)              | estimated                | estimated                    | estimated (REST returns none)         | ✓ (exact)             |
| Previews                       | free library samples        | free library samples   | synthesized              | synthesized                  | synthesized                           | synthesized           |
| Max characters per request     | per model                   | per model              | 4096                     | 4096                         | 2,500                                 | 5000                  |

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
- **Sarvam AI** — `POST https://api.sarvam.ai/text-to-speech` with the `api-subscription-key`
  header (REST only; streaming/WebSocket are deliberately not used). Models: `bulbul:v4-flash`
  (default, recommended) and `bulbul:v3`. There is no voice-discovery API, so the documented
  catalogue lives in `providers/sarvam-catalog.ts` (checked 2026-12-02): 37 named v3 speakers
  and 222 v4 Flash persona ids (`<name>_<lang>_<style>`, e.g. `roopa_hi_narration`). Voices are
  listed per model and a speaker from the other model is rejected before any call. Languages:
  `hi-IN en-IN bn-IN gu-IN kn-IN ml-IN mr-IN od-IN pa-IN ta-IN te-IN` (bare codes such as `hi` are
  mapped; with no language, a v4 persona's own language is used). The base64 `audios` reply is
  stored as WAV; only codecs that convert losslessly to WAV are offered (`wav`, `linear16`) —
  mp3/opus/aac/flac/μ-law/A-law would need a decoder. Sample rates 8–48 kHz; the stored take keeps
  the real rate and duration read from the audio. Sarvam's `request_id` (success or error) is kept
  on the take (`voice_generations.provider_request_id`) and the usage event. Errors map from
  Sarvam's codes: 403 `invalid_api_key_error` → invalid key, 402 `insufficient_quota_error` →
  quota, 429 → rate limited, 400 speaker errors → voice not found. Usage is recorded in
  characters but **unpriced**: Sarvam prices in INR per 1,000 characters and the ledger stores
  USD, so no price row is seeded rather than inventing an exchange rate. Not yet exercised with a
  paid key; the invalid-key path was verified against the live API.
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
