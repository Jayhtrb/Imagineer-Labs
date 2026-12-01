# services/render-worker

Trusted Node.js process that turns queued `render_jobs` into MP4 files.

```
loop:
  claim_render_job(worker_id)            ← oldest queued job (or a stale one), FOR UPDATE SKIP LOCKED
  validate spec (@imagineer/video-core)  → invalid: fail_render_job(retry = false)
  renderVideo (@imagineer/video-renderer)
    every ~1 s: update_render_job_progress → false? (canceled/reassigned) → abort
  upload renders/<workspace_id>/<job_id>.mp4 | .png | .vtt
  complete_render_job(output_path, bytes, render_ms)
  on transient error: fail_render_job(retry = true)   (max 3 attempts)
```

Written in TypeScript rather than Python so it shares the exact React → SVG → resvg → ffmpeg
renderer with the browser preview. The planned FastAPI service (`services/api`) is unaffected.

## Running

Requirements: Node 22, `ffmpeg` with libx264 on `PATH` (or `FFMPEG_PATH`).

```bash
cp .env.example .env        # fill SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
pnpm --filter @imagineer/render-worker start
```

Logs are JSON lines (`render.claimed`, `render.succeeded`, `render.failed`, …). `SIGINT` /
`SIGTERM` abort the current render and requeue it.

## Security

- Uses the **service-role key**: run it only on trusted infrastructure; never expose the key.
- Renders only validated, declarative specs — no user code is executed.
- Remote assets are fetched only from `RENDER_ASSET_HOSTS` (https, no redirects, size-limited).
- Outputs must live under the job's workspace folder (enforced by `complete_render_job`).

## Scaling

Run more instances; `SKIP LOCKED` hands each job to one worker. Each worker renders one job at
a time (CPU-bound). Size workers for ~35–40 ms per 720p frame per core.
