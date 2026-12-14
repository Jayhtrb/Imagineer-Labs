-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — P2: Autonomous Production Runtime
--
-- Extends P0/P1 (no rebuild):
--   production_runs.blueprint_id          links a run to the capability blueprint it executes
--   production_runs.budget                per-run limits (cost/tokens/images/characters, unknown-cost policy)
--   production_runs.replanned_from_run_id auto/manual re-plan lineage after a runtime failure
--   production_blueprints.status          adds 'approved' (human sign-off before a blueprint can run)
--   render_jobs.media_probe               actual output probe written by the render worker (ffprobe)
--   production_workers                    worker heartbeats for the UI (online workers, active runs)
--
-- Migration history reconciliation: the hosted project already had
-- 20261220000000 (production_orchestrator) and 20261221000000
-- (capability_intelligence) applied; their history rows were reconciled before
-- this migration. The browser render migration filename was reconciled to the
-- hosted history version 20261213170356.
-- ════════════════════════════════════════════════════════════════════════════

alter table public.production_runs
  add column if not exists blueprint_id uuid references public.production_blueprints (id) on delete set null,
  add column if not exists budget jsonb not null default '{}'::jsonb
    check (jsonb_typeof(budget) = 'object' and pg_column_size(budget) <= 16384),
  add column if not exists replanned_from_run_id uuid references public.production_runs (id) on delete set null;

create index if not exists production_runs_blueprint_idx on public.production_runs (blueprint_id);
create index if not exists production_runs_queue_idx
  on public.production_runs (status, updated_at)
  where status in ('planning', 'running');
create index if not exists production_runs_replanned_from_idx
  on public.production_runs (replanned_from_run_id)
  where replanned_from_run_id is not null;

alter table public.production_blueprints
  drop constraint if exists production_blueprints_status_check;
alter table public.production_blueprints
  add constraint production_blueprints_status_check
  check (status in ('planned', 'approved', 'used', 'archived'));

alter table public.render_jobs
  add column if not exists media_probe jsonb
  check (media_probe is null or (jsonb_typeof(media_probe) = 'object' and pg_column_size(media_probe) <= 16384));

create table if not exists public.production_workers (
  worker_id text primary key check (char_length(worker_id) between 1 and 120),
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  stopped_at timestamptz,
  concurrency integer not null default 1 check (concurrency between 1 and 64),
  max_steps integer not null default 4 check (max_steps between 1 and 64),
  active_runs jsonb not null default '[]'::jsonb
    check (jsonb_typeof(active_runs) = 'array' and pg_column_size(active_runs) <= 16384),
  processed_runs bigint not null default 0 check (processed_runs >= 0),
  version text check (version is null or char_length(version) <= 80)
);

create index if not exists production_workers_seen_idx on public.production_workers (last_seen_at desc);

alter table public.production_workers enable row level security;

-- Read-only visibility for signed-in users (worker identity/heartbeat only; no
-- workspace data, no write access). Workers write with the service role.
create policy "production_workers: authenticated read"
  on public.production_workers for select to authenticated
  using (true);

revoke all on public.production_workers from anon, authenticated;
grant select on public.production_workers to authenticated;
