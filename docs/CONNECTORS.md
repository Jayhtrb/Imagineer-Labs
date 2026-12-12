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
