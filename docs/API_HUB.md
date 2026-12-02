# Universal API Hub

The API Hub lets each workspace connect AI providers with one or more **key profiles** per
provider, test them, discover models, and track usage and estimated cost.

| Supported provider       | Adapter                   | Key check & model discovery                        |
| ------------------------ | ------------------------- | -------------------------------------------------- |
| OpenAI                   | `OpenAICompatibleAdapter` | `GET /v1/models` (Bearer)                          |
| Anthropic                | `AnthropicAdapter`        | `GET /v1/models` (`x-api-key`, paginated)          |
| Google Gemini            | `GeminiAdapter`           | `GET /v1beta/models` (`x-goog-api-key`, paginated) |
| DeepSeek                 | `OpenAICompatibleAdapter` | `GET /v1/models`                                   |
| Groq                     | `OpenAICompatibleAdapter` | `GET /openai/v1/models`                            |
| Hugging Face             | `HuggingFaceAdapter`      | `whoami-v2` token check, then router `/v1/models`  |
| Custom OpenAI-compatible | `OpenAICompatibleAdapter` | `GET {baseUrl}/models`                             |
| ElevenLabs (voice)       | `ElevenLabsAdapter`       | `GET /v1/models` (`xi-api-key`, TTS models only)   |
| Sarvam AI (voice)        | `SarvamAdapter`           | empty-text `POST /text-to-speech` probe¹           |

Each catalog entry declares `capabilities` (`llm`, `voice`). The [voice engine](VOICE_ENGINE.md) offers only voice-capable connections (ElevenLabs, OpenAI, Sarvam AI, custom endpoints).

¹ Sarvam documents no key-check or model-list endpoint. The test sends a text-to-speech request
with empty text and the `api-subscription-key` header: Sarvam authenticates before validating
(an unknown key gets 403 `invalid_api_key_error`, verified against the live API), so a 400/422
validation error means the key was accepted — no audio is generated and no credits are spent.
402 (no credits) is reported as "rate-limited / out of quota". The models listed are the two
documented Bulbul models.

Video generation is **not** part of the hub yet.

## Security model

```
Browser ──form (key)──▶ Server Action ──▶ service.ts (server-only)
                                            │ AES-256-GCM encrypt (key ring from env)
                                            ▼
                         create_api_credential() RPC ──▶ api_credential_secrets (no API grants)
```

- **Encryption.** Keys are encrypted in the Next.js server with AES-256-GCM before they reach the
  database. The key ring lives only in the server env var `CREDENTIALS_ENCRYPTION_KEYS`; the
  database never sees plaintext. Each ciphertext is bound (AAD) to its workspace id and credential
  id, so copying a ciphertext to another row or tenant makes it undecryptable.
- **Never back to the browser.** Pages read only `api_credentials` (metadata + a display hint
  such as `sk-…abcd`). Server Action results never contain key material. Plaintext exists only
  in memory, for the duration of an outbound provider request.
- **Database isolation.** `api_credential_secrets` has RLS enabled with no policies and no grants
  for `anon`/`authenticated` — direct REST reads return 403. Ciphertext is reachable only through
  `SECURITY DEFINER` RPCs that check workspace role:

  | Action                                   | Minimum role |
  | ---------------------------------------- | ------------ |
  | View connections, models, usage, budget  | viewer       |
  | Test connection / use key / record usage | member       |
  | Add, replace, remove keys; set budget    | admin        |

  Even `get_api_credential_secret()` returns only ciphertext; without the server's key it is
  useless.

- **SSRF protection.** Known providers always use their official base URL (a stored URL is
  ignored). Custom endpoints must be public `https://` URLs; hostnames are resolved and every
  address is checked against private, loopback, link-local, CGNAT, multicast and metadata ranges,
  both when saving and before each request. Redirects are refused. `API_HUB_ALLOW_PRIVATE_ENDPOINTS=true`
  relaxes this for local development only (e.g. Ollama on `http://127.0.0.1:11434/v1`).
- **Redaction.** Provider error bodies are redacted (the key and anything key-shaped) and stored
  as short, generic status messages.

## Configuration

```bash
pnpm generate:encryption-key            # prints e.g. k20261201:<base64>
```

Set the output as `CREDENTIALS_ENCRYPTION_KEYS` in `apps/web/.env.local` and in your hosting
provider's server-side environment. **If this value is lost, stored keys cannot be recovered** —
keep it in your secret manager.

### Rotating the encryption key

1. Generate a new entry and **prepend** it: `CREDENTIALS_ENCRYPTION_KEYS=k2:<new>,k1:<old>`.
   New and replaced keys use `k2`; existing ones still decrypt with `k1`.
2. Re-save (replace) keys over time, or add a re-encryption job; once no row has
   `key_id = 'k1'`, remove the old entry.

## Data model (`supabase/migrations/20261202000000_api_hub.sql`)

| Table                    | Purpose                                                                     |
| ------------------------ | --------------------------------------------------------------------------- |
| `api_credentials`        | Connection profiles: provider, label, base URL, key hint, status, last test |
| `api_credential_secrets` | Ciphertext, IV, auth tag, key id — no direct access                         |
| `api_credential_models`  | Models discovered by the last successful test                               |
| `api_usage_events`       | Append-only ledger: operation, model, tokens, latency, cost                 |
| `api_model_pricing`      | Reference prices per million tokens (exact id or `prefix*`)                 |
| `api_hub_settings`       | Per-workspace monthly budget and alert threshold                            |

RPCs: `create_api_credential`, `replace_api_credential_secret`, `get_api_credential_secret`,
`record_api_credential_test`, `api_usage_summary` (security invoker).

## Usage & cost

- Connection tests are recorded as `connection_test` events; text-to-speech as `voice.tts` with
  `unit = "characters"`; image generation as `images.generate` with `unit = "images"` and the
  image count in `output_tokens` (usage rows and pricing carry a `unit`: tokens, characters,
  seconds or images). Image events are **always unpriced** for now: the pricing table only models
  per-million prices, and no per-image price is invented. See [VISUAL_ASSETS.md](VISUAL_ASSETS.md).
- Future inference/generation code calls `recordUsage(db, {...})` from
  `apps/web/src/lib/api-hub/service.ts` after each provider call. Cost is estimated from
  `api_model_pricing` (exact match first, then the longest `prefix*` match, latest
  `effective_from`); models without a price are stored with `cost_usd = NULL` and shown as
  "unpriced".
- **Pricing is not seeded**, because provider prices change. Insert rows with the service role
  (SQL editor or a migration), citing `source_url`:

  ```sql
  insert into public.api_model_pricing (provider, model_pattern, input_per_million_usd, output_per_million_usd, source_url)
  values ('openai', 'example-model*', 1.00, 4.00, 'https://…/pricing');
  ```

- Budgets are informational today (status and warning in the UI). Enforcement — blocking calls
  over budget — belongs in the future inference path.

## Adding a provider

1. Add the id to `PROVIDER_IDS` / `PROVIDERS` in `packages/providers/src/catalog.ts`.
2. Add it to the `public.ai_provider` enum in a new migration (`alter type … add value`).
3. Implement `ProviderAdapter` (extend `BaseAdapter`, or reuse `OpenAICompatibleAdapter`), register
   it in `packages/providers/src/registry.ts`, and add tests with a fake `fetch`.
4. Run `pnpm db:types` to regenerate database types.

New capabilities (chat, embeddings, image/video generation) are added as optional methods on
`ProviderAdapter`, so existing adapters keep compiling.

## Tests

- `packages/providers` — adapters (headers, pagination, error mapping, redaction), catalog, pricing.
- `apps/web/src/lib/api-hub` — encryption (round trip, AAD binding, tampering, rotation), SSRF
  guard, and the service with a fake Supabase client (plaintext never sent to the DB).
- `apps/web/src/app/(app)/api-hub` — action authorization and workspace scoping, UI components.
- `supabase/rls-tests/api_hub_rls.sql` — role matrix, cross-tenant isolation, secrets table
  inaccessibility, append-only usage, cascade behaviour (`pnpm db:test`).
