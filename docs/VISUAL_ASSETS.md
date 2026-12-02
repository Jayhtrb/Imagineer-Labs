# Visual Asset Studio

The Visual Asset Studio turns AI Director scene visual directions into AI-generated image
candidates. Users review the candidates; only explicitly approved ones become available to the
Video Engine. The workflow is **hybrid**:

1. AI proposes a visual prompt for a scene. The user can edit it.
2. AI generates one or more image candidates.
3. The user reviews them and approves or rejects each one.
4. Only approved assets can be inserted into a composition, and only by an explicit user action.
   Nothing is inserted, replaced or altered automatically.

> **Status: Increments 1, 1.1 and 2.1.** Done so far:
>
> - the architecture, schemas, asset lifecycle and storage;
> - asset integrity;
> - **production OpenAI and Gemini image adapters**.
>
> There is **no UI** yet. **Live provider calls are off by default.** They run only for providers
> listed in `IMAGES_LIVE_PROVIDERS`; keep that unset in production until the security review is
> done. The offline mock provider exercises the whole lifecycle. Video generation is out of scope.

```
AI Director scene ──proposeScenePrompt──▶ prompt proposal (editable)
                                              │ propose_visual_assets (N candidates)
                                              ▼
                     visual_assets: proposed ──start_visual_generation──▶ generating
                                              │   provider adapter (@imagineer/images)
                                              │   API Hub credential, decrypted server-side
                                              ▼
       validate bytes (untrusted) ─▶ private bucket "assets" ─▶ complete_visual_candidate
                                              ▼
                     generated ──review_visual_asset──▶ approved ─(explicit, Increment 2)─▶ attached
                          │                                 │
                          └────────▶ rejected ◀─────────────┘     failed ─▶ retry · archived
```

## What already existed, and what is reused

| Need            | Reused                                                                                     | New in this increment                                                                |
| --------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Credentials     | API Hub `api_credentials` (AES-256-GCM, `unlockConnection`)                                | —                                                                                    |
| Model discovery | API Hub's discovered model list (`api_credential_models`)                                  | `discoverImageModels()` filters it to image models                                   |
| Usage and cost  | API Hub `api_usage_events` via `recordUsage`                                               | unit `images`; `recordUsage` returns the event id                                    |
| Tenancy         | `private.require_workspace_role`, RLS, composite same-workspace keys                       | —                                                                                    |
| Storage pattern | The Voice Engine's "upload only to the path the database expects" policy                   | the `assets` bucket                                                                  |
| Asset library   | **None existed.** `/assets` was a placeholder page.                                        | `public.assets` — the single workspace asset library for uploads and generated files |
| Scene direction | Director `visualSchema` (layout, headline, subtext, background) and the storyboard palette | `proposeScenePrompt()`                                                               |

There is no second credential system, asset table or bucket.

## Image provider architecture (`packages/images`)

| File                                       | Purpose                                                                                                              |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `types.ts`                                 | `ImageProvider` interface; normalized request and result types; formats, qualities, aspect ratios; `ProviderLicence` |
| `capabilities.ts`                          | Capability profiles per model pattern, `resolveSize()`, `discoverImageModels()`                                      |
| `request.ts`                               | `imageRequestSchema` and `normalizeRequest()`: validates a request and fits it to a model                            |
| `errors.ts`                                | `ImageGenerationError` with normalized codes, retryability and redacted detail                                       |
| `validate.ts`                              | `validateImageBytes()`: untrusted-file validation                                                                    |
| `lifecycle.ts`                             | The state machine (mirrors the database table)                                                                       |
| `prompt.ts`                                | `proposeScenePrompt()`: Director scene → prompt proposal                                                             |
| `usage.ts`                                 | Usage shape for the API Hub ledger                                                                                   |
| `mock.ts`, `png.ts`                        | Deterministic offline provider that produces real PNG files                                                          |
| `adapters/openai.ts`, `adapters/gemini.ts` | Provider adapters (OpenAI Images API, Gemini `generateContent`); live only when enabled by configuration             |
| `adapters/shared.ts`                       | Strict base64 decoding, transport-error mapping, request timeout                                                     |
| `registry.ts`                              | `getImageProvider(id)`, the only place a new provider is registered                                                  |

**The contract.** Callers build an `ImageGenerationInput`:

- model, prompt, optional negative prompt;
- aspect ratio, number of candidates, quality, output format;
- optional seed and allow-listed provider settings.

`normalizeRequest()` validates the shape and fits it to the model's capabilities:

- **Hard incompatibilities throw:** unknown model, unsupported format, unknown provider setting,
  prompt too long.
- **Soft ones are adjusted and listed in `warnings`:** too many candidates (clamped), an
  unsupported negative prompt, quality or seed (dropped), a non-exact size (nearest supported).
  The user sees exactly what was sent.

The adapter receives the normalized request plus an `ImageRequestContext` (API key, base URL,
fetch, timeout) and returns an `ImageGenerationResult`:

- images as **untrusted bytes** plus the MIME type the provider declared;
- the counts requested and returned;
- usage (images, and tokens if reported);
- scalar provenance metadata (request id, creation time, revised prompt, seed);
- `licence: null` unless the provider's response states terms.

**Adding a provider** means one adapter file, one capability profile and one line in the registry.
It needs an API Hub provider id for credentials, plus the provider added to
`private.valid_image_provider` in a migration. The Director and the Video Engine don't change.

## Provider adapters (Increment 2.1)

Every request and response mapping, and every capability value, was checked against the providers'
published API documentation on **2026-12-02** (`DOCS_CHECKED_ON`). Where the docs don't confirm an
option for a model, it is left out rather than guessed. Models without a profile are never
offered. Discovery filters the model list the API Hub already holds for each connection.

### OpenAI: `POST {base}/images/generations`

| Models                                                                                                               | Sizes                                                                                                                                                               | Quality (Imagineer → API)                   | Formats                 | Settings                                                                                     |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------- |
| `gpt-image-2`, `gpt-image-2-2026-04-21`, `gpt-image-2.5-sunburst`, `gpt-image-2.5-flare` (+ `-2026-09-08` snapshots) | Custom `WxH`: multiples of 16, aspect ≤ 3:1, ≤ 3840×2160, 655,360–8,294,400 px. Requested at a 1536 px long edge (16:9 → 1536×864), below the "experimental" range. | draft/standard/high → `low`/`medium`/`high` | PNG, JPEG, WebP (exact) | `background` (auto/opaque/transparent), `moderation` (auto/low), `outputCompression` (0–100) |
| `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`, `chatgpt-image-latest`                                              | Documented standard sizes only: 1024×1024, 1536×1024, 1024×1536                                                                                                     | same                                        | same                    | same                                                                                         |

- Up to 8 images per request. The API allows 10; Imagineer caps proposals at 8.
- Prompts are capped at 4,000 characters (the API allows 32,000).
- No negative prompt or seed, because the API has neither.
- **Combination rules** are checked before an attempt starts: a transparent background needs PNG
  or WebP; compression applies only to JPEG and WebP.
- GPT image models always return base64 (`b64_json`). `response_format` is never sent, and a
  response that contains only a URL is rejected. **URLs are never fetched.**
- **Not supported, per the docs:**
  - `gpt-image-1` (shut down 2026-10-23);
  - `gpt-image-1-mini` and `gpt-image-1.5` (their status is contradictory in the docs);
  - `dall-e-2` and `dall-e-3` (legacy "retired image models");
  - `xhigh` and `max` quality, streaming and partial images, and GIF or SVG output (not raster
    formats we accept).

### Gemini: `POST {base}/models/{model}:generateContent`

| Model                             | Size tiers (`imageSize` setting) |
| --------------------------------- | -------------------------------- |
| `gemini-nano-banana-2.1`          | `1K`, `2K`, `4K`                 |
| `gemini-3.1-flash-image`          | `512`, `1K`, `2K`, `4K`          |
| `gemini-3.1-flash-lite-image`     | not documented: provider default |
| `gemini-3-pro-image`              | `1K`, `2K`, `4K`                 |
| `gemini-2.5-flash-image` (legacy) | none (fixed sizes)               |

- The request is `generationConfig.responseModalities: ["TEXT","IMAGE"]` plus
  `imageConfig.aspectRatio` (and `imageSize` where supported). All eight Imagineer aspect ratios
  are documented for every model.
- The key goes in the `x-goog-api-key` header, never in the URL.
- **One image per request.** Gemini 3+ models don't support several candidates per request, so the
  adapter makes up to 4 sequential requests. If a later request fails, the images already
  generated (and billed) are kept, and the attempt is recorded as partial with the reason.
- **The model chooses PNG or JPEG.** The actual format comes from the validated bytes, and the file
  is stored under the matching extension and type.
- **Blocking and refusals:**
  - `promptFeedback.blockReason` → `content_policy`;
  - `finishReason` `SAFETY`, `IMAGE_SAFETY`, `PROHIBITED_CONTENT`, `IMAGE_PROHIBITED_CONTENT`,
    `BLOCKLIST`, `SPII`, `RECITATION` or `IMAGE_RECITATION` without an image → `content_policy`;
  - `NO_IMAGE`, or a text-only reply → `no_image`;
  - non-image inline data is ignored.
- Every image carries a SynthID watermark according to Google's documentation. This is recorded as
  `providerDocumentedWatermark`, not as a claim read from the response.
- **Not supported:** Imagen, which Google has shut down.

### Errors and transport

- Both adapters use the shared API Hub HTTP helper: timeout (180 s for images), no redirects, and
  redacted error bodies.
- Failures map to normalized codes: `invalid_key` (401/403), `rate_limited` (429; also Gemini's
  402 out-of-credits), `content_policy`, `invalid_request` (400/404/422), `timeout`, `unreachable`,
  `provider_error`, `invalid_response` (non-JSON, wrong shape, invalid base64) and `no_image`.
- Base64 is decoded strictly, with a 20 MB cap checked before decoding.
- Provider output is untrusted. Every image still goes through `validateImageBytes`, storage
  read-back and the integrity attestation. **Nothing becomes ready because a provider said so.**

### Live calls

`IMAGES_LIVE_PROVIDERS=openai,gemini` (server-only) enables real calls per provider. When it is
unset, adapters refuse with `not_enabled` before an attempt is started or a key is decrypted.
Automated tests never make real calls; they mock `fetch`.

## Asset lifecycle

`visual_assets` holds one row per **candidate**. Candidates proposed together share a `batch_id`
(one prompt, N images).

| State        | Meaning                                                                             | Next                            |
| ------------ | ----------------------------------------------------------------------------------- | ------------------------------- |
| `proposed`   | Prompt exists; no image yet. The prompt is still editable (`update_visual_prompt`). | generating, archived            |
| `generating` | A provider call (attempt) is in flight                                              | generated, failed               |
| `generated`  | A validated image is stored in the library (`asset_id`)                             | approved, rejected, archived    |
| `failed`     | Provider error, invalid image, or no image returned (`error_code`)                  | generating (retry), archived    |
| `approved`   | A member explicitly approved it; now **insertable**                                 | attached, rejected, archived    |
| `rejected`   | A member explicitly rejected it                                                     | approved (reconsider), archived |
| `attached`   | Recorded as inserted into a composition revision by the user                        | — (detach comes later)          |
| `archived`   | Hidden from the studio                                                              | —                               |

- The database enforces transitions. A trigger checks `private.visual_asset_transitions` on every
  status change, including privileged writes. `lifecycle.ts` mirrors that table, and a unit test
  fails if they diverge.
- **Audit:** every creation and status change appends a row to `visual_asset_events` (from, to,
  actor, attempt, note) through a `SECURITY DEFINER` trigger. Clients can only read it.
- **Generation attempts:** `visual_generation_attempts` records each provider call:
  - the normalized request snapshot, provider, model and connection;
  - counts requested and returned;
  - outcome (`running`, `succeeded`, `partial`, `failed`) and error code;
  - images billed, and the linked API Hub usage event.
- **Provenance per candidate:**
  - its source (Director session, version, scene id), prompt and negative prompt;
  - parameters, provider, model and connection;
  - provider-reported metadata (request id, revised prompt, seed, requested size, warnings);
  - the stored file's MIME type, dimensions, byte size and SHA-256 (on the `assets` row);
  - who reviewed it, when, and their note.

## Approval workflow

- **Members** can propose, generate, approve, reject, archive and upload. **Viewers** can read
  everything, including history, but can't change anything. Every RPC checks the role on the row's
  workspace.
- Approval requires a stored, ready image (`asset_id`). Generation never approves anything.
- `record_visual_asset_attachment` only _records_ that a user inserted an approved asset into a
  specific, existing composition revision. It never edits a composition, and the composition
  must be in the same workspace. The insertion itself is Increment 2's explicit user action. It
  will go through the normal `save_composition` path, so it creates a checkpointed revision and
  can be undone.

## Storage and security boundaries

- **Workspace scoping:** all four tables carry `workspace_id`, with RLS for reads. All writes go
  through `SECURITY DEFINER` RPCs that call `private.require_workspace_role`. Composite foreign
  keys keep projects, storyboards, connections, assets and compositions in the same workspace.
- **Private bucket `assets`:**
  - 20 MB per file; PNG, JPEG and WebP content types only.
  - Paths are `<workspace_id>/uploads/<asset_id>.<ext>` and
    `<workspace_id>/generated/<candidate_id>.<ext>`.
  - Members may read only their workspace's folder.
  - Writes are allowed only to a path the database is expecting, at the right lifecycle step: a
    pending upload row, or a candidate that is `generating`.
  - No client updates or deletes.
  - Access is through short-lived signed URLs (5 minutes; `getAssetSignedUrl`).
- **Credentials:**
  - Keys are decrypted only inside the server-side service, per call, from the API Hub. They are
    never returned, logged or stored with an asset.
  - Provider error details pass through `redactSecrets`.
  - Providers that aren't live are refused before an attempt starts or a key is decrypted.
- **Untrusted files:** `validateImageBytes()` checks provider output and uploads alike:
  - The format comes from magic bytes, not the file name or declared type. Only PNG, JPEG and
    WebP are accepted; SVG (scriptable), GIF, HTML and anything else is rejected.
  - The declared MIME type must match the real one.
  - Dimensions come from the file's own header: 16–8192 px per side and at most 40 MP, which
    guards against decompression bombs.
  - Truncated files, and files with anything appended after the image, are rejected: PNG must end
    with IEND, JPEG with EOI (only zero padding may follow), and the WebP RIFF size must cover the
    file exactly. This defeats appended polyglot payloads.
  - Files are capped at 20 MB; SHA-256 and MD5 are recorded.
- **Integrity before "ready":** see [Asset integrity](#asset-integrity) below.
- **No server-side URL fetching:** the server never fetches user-supplied URLs. Image bytes arrive
  only from the provider's API response or from an upload body. If a provider can return image
  URLs, Increment 2 must request inline data, or fetch only from that provider's own fixed hosts.
- **Prompts as data:** Director scene text is cleaned before going into a prompt (control
  characters and `<>{}` removed). Prompts are data sent to a provider. They are never executed,
  and never mixed with credentials.

## Asset integrity

An asset (upload or generated candidate) becomes `ready` only if **both** checks pass in the
database, inside `complete_asset_upload` / `complete_visual_candidate`. Anything else fails
closed and the asset stays `pending` (or the candidate stays `generating` and then fails).

### 1. Storage proves which bytes are stored (`private.verify_stored_object`)

Behaviour of Supabase Storage (`storage-api` v1.103.0), confirmed by uploading real files:

| `storage.objects.metadata` field | Who sets it                                                                                                       | Used as                                                                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `size`, `contentLength`          | Storage server, measured from the received bytes                                                                  | **Proof**: must equal the registered byte size (both must be numbers)                                                                |
| `eTag`                           | Storage server: quoted hex MD5 of the content for single-part uploads                                             | **Proof**: must equal the registered MD5. Multipart eTags (`"…-N"`), which don't identify the content, are rejected as unverifiable. |
| `mimetype`                       | Copied from the uploader's `Content-Type` header. A text file uploaded as `image/png` is recorded as `image/png`. | **Consistency only**: must equal the registered type; never treated as proof of format                                               |

The object must exist, and `metadata` must be a JSON object containing `size`, `mimetype` and
`eTag`. Missing, mistyped or malformed metadata is rejected.

### 2. The trusted server vouches for the content (`private.verify_asset_attestation`)

The database can't parse images, so the format and dimension checks are done by the web server:

1. Uploads only:
   - Sniff the real format from magic bytes, then strip metadata (see below).
   - Validate the cleaned bytes strictly: format, MIME agreement, header dimensions, size, and
     nothing truncated or appended.
2. Register the file's type, size, dimensions, SHA-256 and MD5, and get the one path it may be
   stored at.
3. Upload. `upsert` is off and clients have no update or delete policy, so an object can't be
   replaced once stored.
4. **Read the stored object back from Storage**, re-hash it and re-validate it. The attestation
   covers what is really stored, never what the server meant to upload. If someone else's bytes
   are at the path, the hash differs and nothing is attested.
5. Sign an attestation: `HMAC-SHA256(key, payload)`, sent as `<keyId>.<hex>`. The payload signs:
   - the kind (`upload` or `generated`), asset or candidate id, attempt id and workspace;
   - the storage path, MIME type, byte size, width and height;
   - the SHA-256 and MD5.
6. The RPC recomputes the HMAC with the same key from `private.asset_integrity_keys`, which no
   client can read. The payload format is shared byte for byte by
   `apps/web/src/lib/visual-assets/integrity.ts` and `private.asset_attestation_payload`. Fixed
   test vectors in both test suites keep them identical.

A direct RPC call can't forge this, because the caller has no key. So these all stay pending:

- fabricated metadata;
- a spoofed MIME type, wrong dimensions or a wrong hash;
- an attestation replayed from another asset, kind or attempt;
- an arbitrary file at an expected path.

`assets_ready_requires_verification` makes `ready` impossible without `md5`, `verified_at` and
`integrity_key_id`, even for privileged writers. Assets marked ready before this migration were
put back to `pending`.

**Keys.**

- `ASSET_INTEGRITY_KEYS="id:base64(32 bytes)[,older…]"` (server-only). The first entry signs.
- Register the same id and secret in the database:
  `insert into private.asset_integrity_keys (key_id, secret) values ('<id>', decode('<base64>', 'base64'))`,
  run as the postgres or service role.
- `pnpm asset-integrity-key` prints both. `--apply-local` wires up local development.
- **Rotate** by adding a new key to the database, putting it first in the env, and keeping old
  rows for as long as old attestations matter. Attestations are only checked at completion, so
  old keys can be removed afterwards.
- With no key configured, uploads and generation fail before anything is registered.

### Metadata stripping (uploads)

Uploads are stripped losslessly **before** they are validated, hashed or stored
(`stripImageMetadata` in `packages/images/src/metadata.ts`), so the library never holds the
private data.

- **Removed:**
  - EXIF: GPS position, camera make, model and serial numbers, timestamps, thumbnails;
  - XMP, IPTC and Photoshop blocks, JPEG comments, PNG text chunks (`tEXt`, `zTXt`, `iTXt`) and
    `tIME`;
  - C2PA/JUMBF, JPEG multi-picture (MPF) data with its embedded secondary images, and unknown
    WebP chunks;
  - everything after the end of the image.
- **Kept, for visual correctness:**
  - **Orientation**, rewritten as a minimal EXIF block containing only the Orientation tag;
  - ICC colour profiles (JPEG `ICC_PROFILE`, PNG `iCCP`, WebP `ICCP`), and PNG `sRGB`, `gAMA`,
    `cHRM` and `pHYs`;
  - JFIF and Adobe APP14 (colour transform).
- Pixel data is never decoded or re-encoded. JPEG scan data is copied byte for byte.
- Malformed EXIF, or an orientation outside 1–8, is **rejected** rather than guessed at, so an
  unreadable orientation is never silently lost.
- Checked with an independent decoder (Pillow) on real JPEG, PNG and WebP fixtures carrying GPS,
  camera details, XMP, comments and appended payloads. Pixels were identical, orientation was
  unchanged (6, 3 and 8), the EXIF reduced to Orientation alone, ICC profiles were identical, and
  no GPS, XMP or comments remained.
- **Generated images are not stripped.** They hold no user location data, and providers may embed
  provenance such as C2PA that is worth keeping. They are still strictly validated, so nothing
  can be appended after the image.

### What the database cannot enforce

- **Image validity.** Postgres can't parse images. Format, dimensions and structure are proven
  only by the trusted server's attestation. This is only as strong as the secrecy of
  `ASSET_INTEGRITY_KEYS` and of the database's key table. Anyone holding the key, which means
  the server itself, could attest anything.
- **MIME type.** Storage records the uploader's `Content-Type`, so the database can only check it
  matches the registration. The real format is established by the attested validation.
- **MD5.** It is used as Storage's content identifier, and collisions can be crafted. But the
  object can't be replaced after upload, and the attestation also covers SHA-256 of the bytes
  the server read back, so a collision can't swap content behind an attestation.
- **Multipart uploads** produce eTags that don't identify the content. They are rejected, so files
  must be uploaded in a single part. The server's standard upload does this; the bucket's 20 MB
  limit keeps it practical.
- **Abandoned objects.** Bytes uploaded to a registered path but never completed, or a garbage
  object a member stored deliberately, stay in that workspace's folder as unregistered junk.
  They are never `ready`, never signed and never listed as assets. Cleanup needs a service-role
  job (future work).
- **Re-validation on use.** Any consumer of an asset, such as composition insertion and rendering
  in Increment 2, should check that `status = 'ready'` and verify the bytes' SHA-256 against the
  row before use.

### Other limitations

- The renderer can't yet read library assets: composition image assets are `data:` URIs or
  allow-listed `https://` URLs. Increment 2 must choose how an approved library asset is
  referenced at render time, e.g. a workspace-checked reference resolved like voice takes. That
  is where the SHA-256 re-check belongs.

## Provenance and licensing

- We record **what the provider told us**: provider, model, request id, timestamps, revised
  prompt, seed, and the exact bytes' hash. We also record what we asked for: the normalized
  request.
- **We never claim a licence.** The `licence` field stays `null` unless the provider's response
  itself states terms (`source: "provider_response"`). Generated assets are not marked as
  licensed, royalty-free or owned by anyone. Users remain responsible for checking each
  provider's terms.
- Uploads record who uploaded them and when. No rights information is inferred.

## Usage tracking

- Each live-provider attempt records one API Hub usage event: operation `images.generate`, unit
  `images`, with the image count in `output_tokens` and the provider, model, connection, success
  and latency. Failures are recorded with 0 images. The event id is linked from the attempt.
- **No image prices are invented.** Image events are always stored with `cost_usd = NULL`
  (unpriced). The existing pricing table only expresses per-million prices, so a per-image price
  model is future work. The usage summary already counts these events as unpriced.
- **Provider-reported usage** is kept on the attempt (`visual_generation_attempts.usage_details`)
  for audit. OpenAI reports input/output tokens, the text/image token split, and total. Gemini
  reports prompt, candidate, thought and image tokens. Both also record the request count (Gemini
  makes one per image). The ledger event stays unpriced even when tokens are known: providers
  price image tokens differently from text tokens, and the pricing table can't express that
  reliably, so we don't compute a cost.
- `images_billed` on the attempt means _images returned_. Providers may bill differently, for
  example by tokens, or for an image they generated but blocked.
- Failed attempts record a failed usage event with 0 images. There are **no automatic retries**:
  a retry is a new attempt, with its own usage event.
- The offline mock records no usage, matching the AI Director's offline model.
- Configuration: `IMAGES_MOCK_PROVIDER` (default: on outside production).

## Data model

Migrations `supabase/migrations/20261207000000_visual_assets.sql` and
`20261208000000_asset_integrity.sql` (integrity keys, verification columns, fail-closed
completion):

- **Types:** `visual_asset_status`, `asset_origin` (upload/generated), `asset_status`
  (pending/ready/archived).
- **Tables:**
  - `assets` (the library);
  - `visual_assets` (candidates);
  - `visual_generation_attempts`;
  - `visual_asset_events` (audit);
  - `private.visual_asset_transitions`.
- **RPCs:**
  - uploads: `create_asset_upload` (records SHA-256 and MD5), `complete_asset_upload(id, attestation)`;
  - proposals: `propose_visual_assets`, `update_visual_prompt`;
  - generation: `start_visual_generation`, `complete_visual_candidate` (with MD5 and attestation),
    `finish_visual_attempt`;
  - review: `review_visual_asset`, `archive_visual_asset`, `record_visual_asset_attachment`.
- **Storage:** the `assets` bucket and its policies. The usage `unit` checks gain `images`.
- **Limits:** 8 candidates per proposal and attempt; 4 running attempts per workspace.

Server layer: `apps/web/src/lib/visual-assets/service.ts`. It covers model listing, proposals
(from a scene or custom), generation, review, archive, uploads, signed URLs, listings and history.

## Testing

- `packages/images` (70 tests, incl. metadata stripping and 35 provider contract tests in
  `adapters.contract.test.ts` — mocked `fetch`, no paid calls):
  - request normalization and capability fitting, and discovery;
  - file validation: real PNG, JPEG and WebP; MIME mismatch; SVG, GIF and HTML rejection;
    truncated files; size, dimension and bomb limits;
  - lifecycle rules, plus a parity check against the SQL table;
  - adapter gating (`not_enabled`) and the mock (real, deterministic PNGs);
  - error normalization and redaction; prompt proposals; usage.
- `apps/web/src/lib/visual-assets/service.test.ts` (28 tests, incl. 6 running the real OpenAI/Gemini
  adapters through the verified pipeline with mocked network; plus 6 in `integrity.test.ts`):
  - the full offline lifecycle;
  - invalid provider files discarded; provider failures recorded;
  - API Hub key use and unpriced usage, with the key never leaked;
  - non-live providers refused before keys are decrypted;
  - request validation; error mapping;
  - uploads (valid, invalid, storage failure); signed URLs; review permissions;
  - scene proposals; model listing.
- `supabase/rls-tests/visual_assets_rls.sql`:
  - lifecycle enforcement, including privileged writes;
  - proposals and source-scene checks;
  - credential and provider matching;
  - storage path and timing rules;
  - candidate completion; partial and failed attempts; usage linking; refusal of another
    workspace's usage event;
  - retry, review, reconsideration, attachment records (composition untouched);
  - the audit trail and its immutability;
  - uploads with metadata cross-checks; concurrency limits;
  - viewer read-only access; complete cross-tenant isolation; project deletion keeping the
    library.
- `supabase/rls-tests/asset_integrity_rls.sql` (Increment 1.1):
  - valid PNG, JPEG and WebP; spoofed MIME; consistent metadata without, or with a forged,
    attestation;
  - unknown key; a key that isn't registered;
  - incorrect size and content length; missing, mistyped or partial metadata; multipart eTags;
    missing objects;
  - incorrect dimensions and hash; an arbitrary file at the expected path; replayed
    attestations;
  - the same checks for generated candidates (fabricated metadata, wrong kind, spoofed type,
    size, dimensions, checksum, unverifiable eTag);
  - cross-workspace completion; privileged writers blocked by the constraint; legacy rows; keys
    and verifiers private;
  - cross-implementation test vectors.
- `packages/images/src/__tests__/metadata.test.ts`: stripping on real fixtures, orientation
  round-trips, malformed-EXIF rejection.
- `apps/web/src/lib/visual-assets/integrity.test.ts`: test vectors, key parsing, MD5.
- **Live checks against local Supabase Storage** (not in the repo):
  - 18 scenarios: valid PNG, JPEG and WebP; spoofed MIME; missing or forged attestation;
    arbitrary bytes at the expected path; wrong size, dimensions and hash; missing object;
    candidate fabrication and tampering; cross-workspace completion.
  - The real TypeScript service run against real Storage: stripped, verified uploads (secrets
    absent from the bytes served by signed URL) and verified mock generation.
