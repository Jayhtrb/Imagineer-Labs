# Connectors — user-registered MCP servers

Connectors let a workspace add **any MCP server** (Blender, asset tools, custom
APIs) and call its tools from the app. The result — text, images or files — can be
saved to the Asset Library and used in a composition, which then renders through
the normal FFmpeg pipeline.

```
Web (Vercel)                     Trusted render worker (Node, local)
─────────────                    ───────────────────────────────────
/connectors  ── enqueue job ──►  claim_connector_job (service role)
(admin only)                     connect MCP (stdio or streamable HTTP)
                                 call tool → text / images / files
                                 upload outputs → `connectors` bucket
        ◄── job result ────────  complete_connector_job
Save to asset library ──► assets bucket + assets row ──► Scene images ──► render
```

The web app **never spawns processes**. All connector execution happens in the
render worker, which already holds the service-role key and runs ffmpeg.

## Security model

- **Admin-only.** Creating/updating/deleting connectors and queueing jobs requires
  the workspace `admin` role; RLS enforces it and the server actions re-check.
  Members can read connectors and activity.
- **Arbitrary command execution on the worker host.** A stdio connector runs the
  command you configure as the worker user. Only use connectors on a worker you
  control. There is no sandbox; this is the same trust boundary as the existing
  worker (which already runs ffmpeg and writes storage).
- **Secrets are never stored.** Config values may use `${ENV:NAME}` placeholders;
  the worker resolves them from its own environment at call time. Keep secrets in
  the worker’s `.env`, not in the connector form or database.
- **Outputs are bounded**: ≤10 files, ≤12 MB each, ≤40 MB total per call (configurable
  with `RENDER_CONNECTOR_MAX_OUTPUT_BYTES`), 120 s call timeout
  (`RENDER_CONNECTOR_TIMEOUT_MS`), text capped at 100k chars.
- Outputs live in the private `connectors` bucket, readable only by workspace
  members (path prefix check), and are deleted with the connector (`cascade`) —
  remove individual files via Storage as needed.

## Adding a connector

`/connectors` → **Add a connector** (admins). Two transports:

| Transport         | Config                       | Example                                   |
| ----------------- | ---------------------------- | ----------------------------------------- |
| `stdio`           | `command`, `args[]`, `env{}` | `node` + `/abs/path/scripts/echo-mcp.mjs` |
| `streamable HTTP` | `url`, `headers{}`           | `https://mcp.example.com/mcp`             |

Steps: add → **Discover tools** (queues a `discover` job; the worker lists tools
and caches them on the connector) → open a tool → **Call tool** with a JSON
argument object → result appears in **Recent calls**.

### Blender MCP example

Blender MCP is a stdio MCP server that proxies to a TCP socket inside a running
Blender addon (localhost:9876). Because connectors execute on the worker host,
this works when Blender runs on that same machine:

1. Install Blender and the BlenderMCP addon; start the addon server in Blender.
2. Add a connector with transport **stdio**, command `uvx` (or the Python used to
   install the server), args `blender-mcp`.
3. Discover tools (e.g. `get_scene_info`, `execute_blender_code`, asset tools),
   call one, and save an image/GLB output to the Asset Library.

Notes: Blender MCP is **GPL-3.0+** (from v2.4.0) and runs arbitrary Python in
Blender by design; the socket is unauthenticated. Use it only on a trusted,
local worker. For 3D output, the current renderer consumes **images** (and
existing video), not GLB — render a Blender still/frame sequence and save the
PNG to the library, or decode the video with the render worker. True 3D geometry
inside compositions is a separate future capability.

### Local test fixture

`services/render-worker/scripts/echo-mcp.mjs` is a minimal MCP server with two
tools (`echo`, `make_image`). Register it with command `node` and the absolute
path to the script to verify the whole pipeline (discovery, text output, image
output, save-to-library). It requires the worker’s `node_modules`
(`@modelcontextprotocol/sdk`) — run it on the worker host.

## Using connector output in a render

1. Run an image-producing tool.
2. In **Recent calls**, click **Save to asset library** on the image.
3. The image is imported through the existing visual-asset pipeline (`assets`
   bucket, hash/format validation, `assets` row).
4. Open a composition → **Scene images** → choose the connector image for a
   scene → render. The normal render worker encodes the final MP4.

Non-image files (video/GLB) are downloadable from Recent calls; video can be
brought into the pipeline by the existing video/asset flows.

## Data & RPCs

- `public.connectors` — workspace connector configs, cached `tools`, status.
- `public.connector_jobs` — `discover`/`call` jobs with result JSON and attempts.
- Service-role-only RPCs: `claim_connector_job`, `complete_connector_job`,
  `fail_connector_job`, `save_connector_tools`.
- Storage bucket `connectors` (private; members read; worker writes).

## Deployment & environment

- Render worker: `@modelcontextprotocol/sdk@1.32.2`; `RENDER_CONNECTORS=true|false`
  (default true), `RENDER_CONNECTOR_TIMEOUT_MS`, `RENDER_CONNECTOR_MAX_OUTPUT_BYTES`.
  The worker image needs the connector command’s runtime (e.g. `uvx`/Python for
  Blender MCP) — install it in the image or use an HTTP MCP server.
- Web: no new runtime dependency beyond the existing app; the page is
  admin-gated.
- No browser/Chromium is required. MCP stdio processes are spawned by the worker.
- The web app queues jobs only; Vercel never executes connector code.

## Tests

- `services/render-worker/src/connectors.test.ts` — env placeholders, stdio/http
  config validation, tool compaction.
- The end-to-end pipeline was verified locally: discover two tools, call `echo`
  (text), call `make_image` (PNG stored), save to the asset library (64×64 PNG
  `assets` row), then delete.

## Known limitations / next steps

- Secrets are env placeholders, not a per-connector encrypted secret store.
- One job at a time per worker process; no streaming progress (status polling).
- HTTP connectors support streamable HTTP only (no SSE fallback, no OAuth flow).
- No sandbox: connectors are trusted-host features.
- Connector calls are explicit (admin runs a tool); the Director cannot yet call
  connectors as part of a generation plan — that is the next integration step
  (a connector tool as a scene/asset step in the execution plan).

---

## Connector-driven Quick Reels (the Director uses a connector tool)

The creative pipeline can use an MCP connector tool as its **scene-visual engine**.
Instead of AI image generation, each storyboard scene is rendered by the connector
(for example a Blender MCP render tool), imported into the asset library and
inserted into the scene; the reel then renders through the normal FFmpeg path.

### Flow

1. `/quick-reel` → **Scene visuals** → _Connector tool (MCP)_ (admin only).
2. Pick a connector tool (connectors with cached tools and `enabled` appear).
3. Optionally edit the **JSON argument template** — send per-scene arguments.
4. Start the reel. The pipeline runs concepts → storyboard → composition →
   voiceover → **connector visuals** → render.

For each scene without an image the server enqueues one `call` job (through
`connector_jobs`), the worker runs the tool, the first image output is downloaded,
validated/imported into the asset library, inserted into the scene, and the next
scene is queued. One enqueue or one import per request keeps the browser-driven
pipeline resumable and timeout-safe.

### Argument template placeholders

The template is a JSON object; placeholders are substituted inside every string
(arrays and nested objects included):

| Placeholder                | Value                                                                    |
| -------------------------- | ------------------------------------------------------------------------ |
| `{{prompt}}`               | generated per-scene visual prompt (idea + scene + on-screen text + size) |
| `{{scene}}`                | scene name                                                               |
| `{{scene_id}}`             | stable scene id                                                          |
| `{{scene_index}}`          | 0-based scene index                                                      |
| `{{idea}}`                 | the reel idea                                                            |
| `{{width}}` / `{{height}}` | composition size                                                         |

Default: `{"prompt":"{{prompt}}"}` — the common shape for image-producing tools.
Unknown placeholders are left untouched. Example for a tool that wants a scene
number: `{"prompt":"{{prompt}}","scene":{{scene_index}}}` (numbers work when the
placeholder is the whole string value).

### Behavior and safety

- Admin-only: connector tools can run arbitrary commands on the worker host. The
  option is hidden for members and `startQuickReelAction` re-checks the role.
- If a connector call fails, is disabled, or returns no image, the reel **skips
  that visual and continues** rather than failing; it renders with whatever
  visuals exist.
- If the connector service is unavailable, the reel falls back to a normal render.
- The reel stores `connector_id`, `connector_tool`, `connector_args`,
  `pending_connector_job_id` and `pending_connector_scene_id`; the status pauses
  at `connector` while the worker runs.
- Images are imported through the same validation as manual uploads
  (PNG/JPEG/WebP, max 20 MB, metadata stripped).

### Verified

With the local `echo-mcp.mjs` fixture (`make_image` returning a 64×64 PNG):
a production Quick Reel (10 s, TikTok) ran the full pipeline: 6 `make_image` calls
succeeded, 6 images were imported and inserted into the scenes, the reel reached
READY, and the generated MP4 (1080×1920, 30 fps, H.264/AAC, 2.23 MB) downloaded.
Frames: [reel-frame-2s.png](connectors/reel-frame-2s.png),
[reel-frame-6s.png](connectors/reel-frame-6s.png).
