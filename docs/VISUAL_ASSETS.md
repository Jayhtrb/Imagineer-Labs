# Visual Asset Studio

The Visual Asset Studio turns AI Director scene visual directions into AI-generated image
candidates. Users review the candidates; only explicitly approved ones become available to the
Video Engine. The workflow is **hybrid**:

1. AI proposes a visual prompt for a scene. The user can edit it.
2. AI generates one or more image candidates.
3. The user reviews them and approves or rejects each one.
4. Only approved assets can be inserted into a composition, and only by an explicit user action.
   Nothing is inserted, replaced or altered automatically.

> **Status: Increment 1 (foundation).** This increment contains the architecture, schemas, the
> asset lifecycle, storage, the security boundaries, usage tracking and tests. It has **no UI**.
> **OpenAI and Gemini adapters don't make live calls yet**; they fail with `not_enabled` before
> any key is decrypted. The offline mock provider exercises the whole lifecycle end to end. Video
> generation is out of scope.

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
| `adapters/openai.ts`, `adapters/gemini.ts` | Architecture-only adapters (no live calls yet)                                                                       |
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

**Capability profiles are declared, not verified.** Each profile carries `verified: false` until
Increment 2 checks it against the live API. The profiles are conservative, and models without a
profile can't be used.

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
  - Truncated files are rejected: PNG without IEND, JPEG without EOI, WebP with a bad RIFF size.
  - Files are capped at 20 MB, and a SHA-256 is recorded.
- **Database cross-check on uploads:** `complete_asset_upload` compares the Storage object's
  recorded size and content type with what was registered.
- **No server-side URL fetching:** the server never fetches user-supplied URLs. Image bytes arrive
  only from the provider's API response or from an upload body. If a provider can return image
  URLs, Increment 2 must request inline data, or fetch only from that provider's own fixed hosts.
- **Prompts as data:** Director scene text is cleaned before going into a prompt (control
  characters and `<>{}` removed). Prompts are data sent to a provider. They are never executed,
  and never mixed with credentials.

### Known limitations

- A member who bypasses the app can call `create_asset_upload` with honest metadata and then store
  arbitrary bytes at that path in **their own** workspace. Storage RLS can't inspect file
  contents. The impact is contained to that workspace. The size and content-type cross-check
  catches mismatched metadata, and anything that consumes an asset must re-validate its bytes on
  read before use. Increment 2 will do this when inserting into compositions and rendering.
  Server-side re-encoding is a possible hardening step.
- Image metadata isn't stripped yet. EXIF in JPEG uploads, which can include GPS location, is
  stored as uploaded. Re-encoding or stripping is planned before uploads are exposed in the UI.
- Abandoned uploads (registered but never stored) stay `pending`. A cleanup job is future work.
- The renderer can't yet read library assets: composition image assets are `data:` URIs or
  allow-listed `https://` URLs. Increment 2 must choose how an approved library asset is
  referenced at render time, e.g. a workspace-checked reference resolved like voice takes, without
  changing the rendering architecture.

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
- The offline mock records no usage, matching the AI Director's offline model.
- Configuration: `IMAGES_MOCK_PROVIDER` (default: on outside production).

## Data model

Migration `supabase/migrations/20261207000000_visual_assets.sql`:

- **Types:** `visual_asset_status`, `asset_origin` (upload/generated), `asset_status`
  (pending/ready/archived).
- **Tables:**
  - `assets` (the library);
  - `visual_assets` (candidates);
  - `visual_generation_attempts`;
  - `visual_asset_events` (audit);
  - `private.visual_asset_transitions`.
- **RPCs:**
  - uploads: `create_asset_upload`, `complete_asset_upload`;
  - proposals: `propose_visual_assets`, `update_visual_prompt`;
  - generation: `start_visual_generation`, `complete_visual_candidate`, `finish_visual_attempt`;
  - review: `review_visual_asset`, `archive_visual_asset`, `record_visual_asset_attachment`.
- **Storage:** the `assets` bucket and its policies. The usage `unit` checks gain `images`.
- **Limits:** 8 candidates per proposal and attempt; 4 running attempts per workspace.

Server layer: `apps/web/src/lib/visual-assets/service.ts`. It covers model listing, proposals
(from a scene or custom), generation, review, archive, uploads, signed URLs, listings and history.

## Testing

- `packages/images` (20 tests):
  - request normalization and capability fitting, and discovery;
  - file validation: real PNG, JPEG and WebP; MIME mismatch; SVG, GIF and HTML rejection;
    truncated files; size, dimension and bomb limits;
  - lifecycle rules, plus a parity check against the SQL table;
  - adapters (`not_enabled`) and the mock (real, deterministic PNGs);
  - error normalization and redaction; prompt proposals; usage.
- `apps/web/src/lib/visual-assets/service.test.ts` (15 tests):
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
- A live check against local Supabase verified the Storage policies and metadata cross-check with
  real Storage, including signed URLs returning the exact bytes and other tenants being refused.
  That check isn't in the repo.
