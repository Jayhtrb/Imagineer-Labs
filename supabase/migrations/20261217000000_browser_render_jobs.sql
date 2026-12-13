-- Browser render jobs table: stores jobs for the browser-renderer service.
-- Each job holds a self-contained HTML scene and render parameters; the
-- service claims jobs atomically, renders them via Playwright + FFmpeg,
-- uploads the MP4 to storage, and marks the job done.

create table if not exists browser_render_jobs (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references workspaces(id) on delete cascade,
  -- Optional link to a composition this scene was derived from
  composition_id    uuid references compositions(id) on delete set null,
  -- Self-contained HTML scene document
  scene_html        text not null,
  -- Render parameters
  width             integer not null default 1920 check (width > 0 and width <= 7680),
  height            integer not null default 1080 check (height > 0 and height <= 4320),
  fps               numeric not null default 30 check (fps > 0 and fps <= 120),
  duration_in_frames integer not null check (duration_in_frames > 0 and duration_in_frames <= 108000),
  -- Job lifecycle
  status            text not null default 'queued'
                      check (status in ('queued', 'rendering', 'done', 'failed')),
  worker_id         text,
  claimed_at        timestamptz,
  finished_at       timestamptz,
  -- Output
  storage_path      text,
  error             text,
  -- Timestamps
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Index for the worker poll query: queued jobs ordered by creation time
create index browser_render_jobs_queued_idx
  on browser_render_jobs (created_at)
  where status = 'queued';

-- Index for workspace queries
create index browser_render_jobs_workspace_idx
  on browser_render_jobs (workspace_id, created_at desc);

-- Auto-update updated_at
create trigger browser_render_jobs_updated_at
  before update on browser_render_jobs
  for each row execute function moddatetime(updated_at);

-- RLS: workspace members can read their own jobs; writes go through service role only
alter table browser_render_jobs enable row level security;

create policy "workspace members can view their browser render jobs"
  on browser_render_jobs for select
  using (
    workspace_id in (
      select workspace_id from workspace_members where user_id = auth.uid()
    )
  );

create policy "workspace members can insert browser render jobs"
  on browser_render_jobs for insert
  with check (
    workspace_id in (
      select workspace_id from workspace_members where user_id = auth.uid()
    )
  );

-- Atomic job claim RPC — only the service role (render worker) calls this
create or replace function claim_browser_render_job(p_worker_id text)
returns setof browser_render_jobs
language sql
security definer
set search_path = public
as $$
  update browser_render_jobs
  set
    status     = 'rendering',
    worker_id  = p_worker_id,
    claimed_at = now(),
    updated_at = now()
  where id = (
    select id
    from browser_render_jobs
    where status = 'queued'
    order by created_at
    limit 1
    for update skip locked
  )
  returning *;
$$;

-- Storage bucket for rendered MP4s (created via dashboard or CLI)
-- insert into storage.buckets (id, name, public) values ('browser-renders', 'browser-renders', false)
-- on conflict do nothing;
