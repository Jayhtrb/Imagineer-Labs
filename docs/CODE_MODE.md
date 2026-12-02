# Code Mode

Code Mode is the advanced editor that sits beside **Creative Mode** on every composition. It edits
the same thing Creative Mode does: the composition's declarative JSON (schema v1). That covers
scenes, layers, enter/exit presets, keyframed animations, transitions, audio and subtitles. It
reuses the Video Engine's schema, preview and renderer, and the Voice Engine's timeline audio. There
is no second rendering engine and no AI video generation.

```
                       ┌──────────── composition page ─────────────┐
                       │ Player (Video React)  ◀── one shared draft │
 saved revision rN ───▶│ Creative Mode (settings, durations)        │
                       │ Code Mode drawer                           │
                       │   Editor  (Monaco, schema, diagnostics)    │
                       │   AI      (proposal → diff → apply)        │
                       │   Script  (browser sandbox → diff → apply) │
                       │   History (checkpoints, compare, restore)  │
                       └──────────────┬─────────────────────────────┘
                                      │ save(spec, expectedRevision=N, source)
                                      ▼
            save_composition RPC ─▶ checkpoint rN ─▶ store rN+1   (stale N → rejected)
```

## Where things live

| Piece                                                        | Location                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Guard, diagnostics, scopes, diff/merge, patch, JSON Schema   | `packages/code-mode/src/{guard,diagnostics,scope,structure,patch,json-schema}.ts` |
| AI assistant (prompts, validation, risk flags, offline mock) | `packages/code-mode/src/{assistant,mock}.ts`                                      |
| Sandbox protocol, runner and worker sources, CSP             | `packages/code-mode/src/sandbox.ts`                                               |
| Sandbox runner route (served with its own CSP)               | `apps/web/src/app/sandbox/runner/route.ts`                                        |
| Browser sandbox client                                       | `apps/web/src/lib/code-mode/sandbox-client.ts`                                    |
| Assistant service (model routing via the API Hub)            | `apps/web/src/lib/code-mode/service.ts`                                           |
| Server actions                                               | `apps/web/src/app/(app)/projects/code-actions.ts`                                 |
| Drawer, Monaco wrapper, draft sync, review, history, scripts | `apps/web/src/app/(app)/projects/_components/code-mode/`                          |
| Revisions + checkpoints                                      | `supabase/migrations/20261206000000_code_mode.sql`                                |
| End-to-end scenario                                          | `e2e/code-mode.e2e.cjs` (`pnpm e2e:code-mode`)                                    |

## Editor

- **Monaco** (`monaco-editor@0.57.0`, pinned) is served from our own origin. `apps/web/scripts/copy-monaco.mjs`
  copies the package's prebuilt bundle into `public/monaco/` before `dev` and `build` (the folder
  is git-ignored). No third-party CDN is contacted at runtime. If Monaco fails to load, the
  editor falls back to a plain text area with the same validation.
- **Autocomplete and hover docs** come from a JSON Schema generated from the Video Engine's zod
  schema (`compositionJsonSchemas()`), so the editor and the renderer can never disagree.
- **Diagnostics** come from `analyzeDraft()`, which shows each one as a marker with its exact range and
  in the Problems list (click to jump):
  - JSON syntax errors;
  - untrusted-input guard failures (size, depth, forbidden keys);
  - schema errors from the real `parseComposition`, including cross-field rules that JSON Schema
    can't express (duplicate ids, transition lengths, missing assets);
  - lint warnings, e.g. keyframes past the end of a layer, layers that start after their scene
    ends, layers far off canvas.
- **Formatting**: Format button, `Format Document`, and format-on-paste.
- **Scopes**: edit the whole composition or a single scene. Scene edits are merged back into the
  full composition before validation, and errors elsewhere caused by a scene edit (e.g. renaming a
  scene that narration is anchored to) are explained.
- ⌘/Ctrl+S saves. Monaco's undo history covers typing, AI applies and script applies.

## Live preview and Creative Mode sync

One draft (`useCodeDraft`) feeds the page's Player, Creative Mode's "unsaved changes" state and the
drawer. The rules are pure functions in `draft-state.ts` and are unit-tested:

- **Valid draft**: the preview updates as you type.
- **Invalid draft**: the preview keeps the last valid version. You can **Revert to last valid**,
  **Discard**, or fix the code; Save stays disabled until it validates.
- **Every draft is based on one saved revision.** When a newer revision arrives (a Creative Mode
  save, narration placement, another tab or a teammate):
  - if the draft is clean, it is adopted silently;
  - otherwise it waits in a banner offering **Merge my changes**, **Compare**,
    **Keep mine (overwrite on save)** or **Discard mine**. Nothing is overwritten silently in either
    direction.
- **Merging** is a three-way structural merge (base → mine onto latest). Scenes, layers and
  tracks are matched by `id`, so edits to different scenes, layers or properties combine cleanly.
  A value changed on both sides is listed and resolved to the saved value.
- **Crash recovery**: a dirty draft is kept in this browser's `localStorage` and offered back after a
  reload. If the composition changed since, you are warned to review before saving.

## Versioning and recovery

Migration `20261206000000_code_mode.sql`:

- `video_compositions.revision` increments on every content change, and every app write goes
  through `save_composition(…, p_expected_revision, p_source, p_summary)`. A stale revision raises
  `40001` and the UI offers a merge. Applies to Creative Mode, Code Mode, the AI assistant, scripts,
  narration placement and the AI Director.
- **Safe checkpoints**: before any content change lands, a trigger copies the replaced revision
  into immutable `composition_checkpoints`, recording how and by whom that revision was made. This
  covers direct table updates too, so no path can skip it. Clients can't write, edit or delete
  checkpoints. The newest 200 per composition are kept.
- **Rollback**: `restore_composition_checkpoint` copies a checkpoint forward as a _new_ revision, so
  the state it replaces is checkpointed too. Rollbacks are undoable and history only grows.
  **History** shows each revision's source (Creative Mode, Code Mode, AI assistant, Script,
  Narration, AI Director, Restored), and offers **Compare** (diff), **Restore** and **Undo last
  save**.
- Render jobs record `composition_revision`, the revision they were rendered from.

## AI code assistant

Describe a change ("make the title bounce in", "purple background", "slower animations"). The
assistant returns a proposal that you review as a diff, then apply to the draft. Saving remains a
separate step.

1. The browser sends the current draft (which can be unsaved), the scope and the instruction.
   The server re-checks membership and treats the draft as untrusted input (guard + schema).
2. Models come from the same provider-agnostic routing as the AI Director: the workspace's
   model chain, or healthy API Hub connections, then the offline assistant (when
   `DIRECTOR_MOCK_PROVIDER` allows it). Keys are decrypted per call on the server. Usage is
   recorded as `code.assist` for every attempt, including failed ones.
3. The model must answer with **JSON Patch operations against the scoped document**, which is
   data, not code. The patch is applied to a copy, guarded and validated with `parseComposition`.
   An invalid result gets one repair round that includes the exact errors, then the next model is
   tried.
4. **Risk flags** require an extra confirmation before applying: new external URLs (the renderer
   fetches remote assets only from allow-listed hosts), removed scenes, removed audio tracks, large deletions.
5. The browser re-validates the proposal and shows a structured change list plus a Monaco diff.
   **Apply to draft** merges into the draft if you kept typing meanwhile; your newer edits win any
   overlap. It saves nothing. The saved revision is labelled `ai_assistant` with your
   instruction as its summary.

## Transform scripts (sandboxed)

Scripts are optional JavaScript that edits a copy of the draft, e.g. to stagger every text
entrance. The return value is treated like any untrusted proposal: validated, diffed, then applied
to the draft only if you choose.

```js
composition.scenes.forEach((scene) =>
  scene.layers.filter((l) => l.type === "text").forEach((l, i) => (l.from = i * 4)),
);
return composition;
```

Helpers: `helpers.frames(seconds)`, `seconds(frames)`, `clone`, `range`, `clamp`, `lerp`;
`console.log` is captured (50 lines).

## Security boundaries

| Boundary                                  | What enforces it                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **No server-side execution**              | Scripts never reach the server. The app server, the render workers and the AI assistant handle only JSON data validated by the Video Engine schema. Compositions are interpreted, never evaluated.                                                                                                                                                                                                                                       |
| **Isolated execution (browser)**          | Each run creates a fresh `<iframe sandbox="allow-scripts">` (opaque origin, no `allow-same-origin`) loading `/sandbox/runner`, which creates a fresh dedicated Worker; both are destroyed after the run.                                                                                                                                                                                                                                 |
| **No network**                            | The runner's CSP (`default-src 'none'; connect-src 'none'; img-src 'none'; …`) also applies to its blob worker. As defence in depth, the worker deletes `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `indexedDB`, `caches`, `BroadcastChannel`, timers, `postMessage`, `navigator` and more from the global object and its prototypes before user code exists.                                                |
| **No filesystem, storage or credentials** | The opaque origin has no cookies, `localStorage` or IndexedDB, and can't reach the app's DOM, session or API credentials. The worker has no DOM at all. The sandbox receives only the draft JSON. API keys live encrypted in the database and are decrypted only inside server actions for provider calls.                                                                                                                               |
| **Only our runner script**                | `script-src 'sha256-…' 'unsafe-eval'`: only the hash-pinned runner can run in the document. `unsafe-eval` exists only so the worker can compile the user's script. The CSP `sandbox allow-scripts` directive keeps the document sandboxed even if opened directly. `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` stop other sites embedding it. The route is excluded from the auth proxy, so it never touches the session. |
| **Resource limits**                       | 20 KB scripts, 2 MB input and output, 2 s wall time (the runner terminates the worker; the host destroys the iframe after a 1 s grace period, which also kills runaway loops), one run at a time, 50 log lines. Scripts must be synchronous.                                                                                                                                                                                             |
| **Untrusted output**                      | Messages are accepted only from that iframe, from origin `"null"`, with the current run id and a strict shape (zod). Output is parsed with the untrusted-input guard (size, depth, node count, no `__proto__`/`constructor`/`prototype`), validated as a full composition and shown as a diff. Nothing applies automatically.                                                                                                            |
| **Tenant isolation**                      | Unchanged: RLS on compositions and checkpoints, `SECURITY DEFINER` RPCs that check workspace membership and role, composite same-workspace foreign keys. Viewers can read history but not save, restore, run the assistant or apply scripts.                                                                                                                                                                                             |

### Threat model

| Threat                                                                                                                  | Mitigation                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Malicious script tries to exfiltrate data (fetch, beacon, WebSocket, image, CSS)                                        | No network by CSP in both the document and the worker; capabilities removed; no DOM in the worker. Verified in the e2e: `fetch`, worker `fetch` and image loads are blocked by CSP, and no requests leave during runs.            |
| Script tries to read cookies, storage or the app page                                                                   | Opaque origin (`SecurityError` on cookies and storage); `parent`, `window` and `document` are undefined in the worker.                                                                                                            |
| Script tries to recover blocked APIs (`eval("this")`, prototypes)                                                       | APIs are deleted from every prototype in the global chain; CSP still blocks the network if one survived.                                                                                                                          |
| Denial of service (infinite loop, huge output, many runs)                                                               | Worker terminated at 2 s; iframe destroyed after a grace period; output capped at 2 MB; one run at a time.                                                                                                                        |
| Script returns poisoned data (prototype pollution, oversized or deeply nested JSON, invalid composition, external URLs) | Guard plus schema validation; risk flags; diff review before applying.                                                                                                                                                            |
| Prompt injection via composition text ("ignore previous instructions")                                                  | The model can only return a JSON Patch over the document, which is validated and diffed. Prompts contain no credentials; text in the document is labelled as content, not instructions. Risky results need explicit confirmation. |
| Model or imported JSON smuggles code                                                                                    | Compositions are data; no field is ever evaluated. The renderer and preview interpret a fixed schema.                                                                                                                             |
| SSRF through asset URLs added by code or AI                                                                             | The schema allows only `https://` or `data:` assets; new external URLs are flagged in review; the renderer fetches remote assets only from an explicit host allow-list (disabled by default).                                     |
| Stale tab or teammate overwrites newer work                                                                             | Revision check in `save_composition` (40001), plus merge UI; every replaced revision is checkpointed.                                                                                                                             |
| Forged history (editing, deleting or inserting checkpoints; setting `revision`)                                         | No client grants on checkpoints; `revision` isn't client-updatable; checkpoints are written only by a `SECURITY DEFINER` trigger. Covered by `supabase/rls-tests/code_mode_rls.sql`.                                              |
| Cross-tenant access to drafts, checkpoints or restores                                                                  | RLS on reads; save and restore RPCs check workspace role; restore verifies the checkpoint belongs to the composition. Covered by SQL tests and the e2e.                                                                           |
| Supply chain for the editor                                                                                             | Monaco pinned to an exact version and served from our origin; no runtime CDN.                                                                                                                                                     |

### Known limitations

- **Browser-level isolation only.** The sandbox relies on the browser's opaque-origin iframe,
  CSP and Worker isolation. A browser engine vulnerability could break it. Whether the sandbox
  gets its own OS process depends on the browser (Chromium site isolation usually separates it,
  but this isn't guaranteed for opaque origins).
- **No hard memory cap.** Browsers don't expose per-worker memory limits. A script can allocate
  heavily within its 2 s budget, which affects only the user's own tab.
- **`unsafe-eval` is required inside the runner** to compile user scripts. It is confined to the
  sandboxed, network-less runner document.
- **Server-side execution is intentionally not supported.** If a future phase needs server-side
  code (e.g. headless batch transforms), it must run in a separate isolation tier: a
  microVM or gVisor container per job, with no network or an egress allow-list, a read-only
  filesystem plus a tmpfs scratch, CPU, memory and pid limits, a wall-clock timeout, no
  credentials in the environment, and JSON in and out validated exactly as here. The browser
  sandbox's protocol (`SandboxRun` → `SandboxResult`) is designed to be reused for that.
- Merge conflicts resolve to the saved value with a listed summary. There is no per-conflict
  picker yet.
- Crash recovery is per browser (`localStorage`), not synced across devices.
- Lint rules are a starting set.

## Testing

- `packages/code-mode` (34 tests): guard (pollution, size, depth), diagnostics mapping
  (syntax, schema, cross-field, scene scope), JSON Schema, structural diff and merge, JSON
  Patch, assistant (offline mock, repair round, fallback, unsafe output, risk flags, instruction
  limits), sandbox protocol and CSP.
- `apps/web`: Creative/Code sync and recovery (`draft-state.test.ts`), code actions
  (proposals, untrusted drafts, isolation, conflicts with latest, restore checks, viewer
  rules), revision-checked saves and history in the video service.
- `supabase/rls-tests/code_mode_rls.sql`: revisions, automatic checkpoints, stale-write
  rejection, forged writes, rollback, render revision pinning, roles, isolation, retention.
- `e2e/code-mode.e2e.cjs` (48 checks, real Chromium against the running app): run with the local
  Supabase stack and `DIRECTOR_MOCK_PROVIDER=true pnpm --filter @imagineer/web start`, then
  `pnpm e2e:code-mode`.
