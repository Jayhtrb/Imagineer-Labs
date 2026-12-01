# services/render-worker — video rendering workers (planned)

Placeholder only. **Video generation is intentionally not implemented in this release.**

## Intended design

- Workers pull jobs from a queue (a `render_jobs` table with `FOR UPDATE SKIP LOCKED`, or a
  dedicated broker) — each job carries a `workspace_id`.
- Outputs are written to Supabase Storage under `<workspace_id>/…` paths, protected by storage
  policies that mirror table RLS.
- Status and progress are written back to the job row so the web app can display them.
- Workers run with the service-role key in an isolated environment; they must re-check that every
  input asset belongs to the job's workspace before using it.
- Horizontal scaling: stateless workers, idempotent jobs, retry with backoff, per-workspace quotas.
