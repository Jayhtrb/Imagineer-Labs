-- Browser render jobs: queue for the Playwright + FFmpeg browser-renderer service.
-- Each job holds a self-contained HTML scene and render parameters; the service
-- claims jobs atomically, renders them, uploads the MP4 to the `browser-renders`
-- bucket and marks the job done.
--
-- This migration is idempotent and matches the live schema (the first draft
-- referenced a non-existent `compositions` table and an unconfigured
-- `moddatetime` function; both are corrected here).

create table if not exists public.browser_render_jobs (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  composition_id     uuid references public.video_compositions (id) on delete set null,
  scene_html         text not null,
  width              integer not null default 1920 check (width > 0 and width <= 7680),
  height             integer not null default 1080 check (height > 0 and height <= 4320),
  fps                numeric not null default 30 check (fps > 0 and fps <= 120),
  duration_in_frames integer not null check (duration_in_frames > 0 and duration_in_frames <= 108000),
  status             text not null default 'queued'
                       check (status in ('queued', 'rendering', 'done', 'failed')),
  worker_id          text,
  claimed_at         timestamptz,
  finished_at        timestamptz,
  storage_path       text,
  error              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists browser_render_jobs_queued_idx
  on public.browser_render_jobs (created_at) where status = 'queued';
create index if not exists browser_render_jobs_workspace_idx
  on public.browser_render_jobs (workspace_id, created_at desc);

drop trigger if exists browser_render_jobs_updated_at on public.browser_render_jobs;
create trigger browser_render_jobs_updated_at
  before update on public.browser_render_jobs
  for each row execute function private.set_updated_at();

-- RLS: members read and insert their workspace's jobs; the worker uses the
-- service role (which bypasses RLS).
alter table public.browser_render_jobs enable row level security;

revoke all on table public.browser_render_jobs from anon;
grant select, insert on table public.browser_render_jobs to authenticated;

drop policy if exists "workspace members can view their browser render jobs" on public.browser_render_jobs;
drop policy if exists "workspace members can insert browser render jobs" on public.browser_render_jobs;
drop policy if exists "browser_render_jobs: members read" on public.browser_render_jobs;
drop policy if exists "browser_render_jobs: members insert" on public.browser_render_jobs;

create policy "browser_render_jobs: members read"
  on public.browser_render_jobs for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "browser_render_jobs: members insert"
  on public.browser_render_jobs for insert to authenticated
  with check (private.is_workspace_member(workspace_id));

-- Atomic claim. Service role only: an unauthenticated caller must not be able
-- to move queued jobs into `rendering`.
create or replace function public.claim_browser_render_job(p_worker_id text)
returns setof public.browser_render_jobs
language sql
security definer
set search_path = ''
as $$
  update public.browser_render_jobs
     set status = 'rendering',
         worker_id = left(p_worker_id, 100),
         claimed_at = now(),
         updated_at = now()
   where id = (
     select id
       from public.browser_render_jobs
      where status = 'queued'
      order by created_at
      limit 1
      for update skip locked
   )
  returning *;
$$;

revoke all on function public.claim_browser_render_job(text) from public, anon, authenticated;
grant execute on function public.claim_browser_render_job(text) to service_role;

-- Output bucket (private). Members can read their workspace's renders; the
-- worker uploads with the service role.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('browser-renders', 'browser-renders', false, 524288000, array['video/mp4'])
on conflict (id) do update
  set public = false, file_size_limit = 524288000, allowed_mime_types = array['video/mp4'];

drop policy if exists "browser renders: members read" on storage.objects;
create policy "browser renders: members read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'browser-renders'
    and private.is_workspace_member(private.try_uuid((storage.foldername(objects.name))[1]))
  );
