-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Programmatic Video Engine (Phase 3)
--
-- video_compositions  composition specs (renderer-independent JSON, schema v1)
--                     owned by a project; validated by @imagineer/video-core
--                     in the app, bounded by checks here.
-- render_jobs         MP4 render queue. Each job snapshots the spec, so later
--                     edits never change a queued/finished render.
-- storage: renders    private bucket, objects under <workspace_id>/…
--
-- Permissions: viewer = read · member = create/edit compositions, request and
-- cancel renders · admin = delete any composition. Render workers use the
-- service role through dedicated RPCs.
-- ════════════════════════════════════════════════════════════════════════════

create type public.render_job_status as enum ('queued', 'rendering', 'succeeded', 'failed', 'canceled');

-- Allows a composite FK so compositions can only reference same-workspace projects.
alter table public.projects add constraint projects_id_workspace_unique unique (id, workspace_id);

create or replace function private.try_uuid(value text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then value::uuid
  end;
$$;

-- ─── Compositions ───────────────────────────────────────────────────────────
create table public.video_compositions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  name text not null check (char_length(name) between 1 and 120),
  spec jsonb not null check (jsonb_typeof(spec) = 'object' and pg_column_size(spec) <= 2000000),
  schema_version smallint not null default 1 check (schema_version >= 1),
  width integer not null check (width between 16 and 3840 and width % 2 = 0),
  height integer not null check (height between 16 and 2160 and height % 2 = 0),
  fps smallint not null check (fps between 1 and 60),
  duration_in_frames integer not null check (duration_in_frames between 1 and 36000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  updated_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint video_compositions_project_fk foreign key (project_id, workspace_id)
    references public.projects (id, workspace_id) on delete cascade
);

create index video_compositions_project_idx on public.video_compositions (project_id, updated_at desc);
create index video_compositions_workspace_idx on public.video_compositions (workspace_id);

create or replace function private.set_composition_audit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce((select auth.uid()), new.updated_by);
  if tg_op = 'UPDATE' then
    -- Ownership columns are immutable.
    new.workspace_id := old.workspace_id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

create trigger video_compositions_audit
  before insert or update on public.video_compositions
  for each row execute function private.set_composition_audit();

-- ─── Render jobs ────────────────────────────────────────────────────────────
create table public.render_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  composition_id uuid references public.video_compositions (id) on delete set null,
  composition_name text not null check (char_length(composition_name) <= 120),
  spec jsonb not null check (jsonb_typeof(spec) = 'object' and pg_column_size(spec) <= 2000000),
  width integer not null,
  height integer not null,
  fps smallint not null,
  duration_in_frames integer not null,
  status public.render_job_status not null default 'queued',
  progress real not null default 0 check (progress between 0 and 1),
  attempts smallint not null default 0,
  worker_id text check (char_length(worker_id) <= 100),
  locked_at timestamptz,
  output_path text check (char_length(output_path) <= 500),
  output_bytes bigint check (output_bytes >= 0),
  render_ms integer check (render_ms >= 0),
  error text check (char_length(error) <= 1000),
  requested_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index render_jobs_workspace_idx on public.render_jobs (workspace_id, created_at desc);
create index render_jobs_composition_idx on public.render_jobs (composition_id, created_at desc);
create index render_jobs_queue_idx on public.render_jobs (created_at) where status in ('queued', 'rendering');

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.video_compositions enable row level security;
alter table public.render_jobs enable row level security;

create policy "compositions: members read"
  on public.video_compositions for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "compositions: members create"
  on public.video_compositions for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "compositions: members update"
  on public.video_compositions for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "compositions: creators and admins delete"
  on public.video_compositions for delete to authenticated
  using (
    private.has_workspace_role(workspace_id, 'admin')
    or (created_by = (select auth.uid()) and private.has_workspace_role(workspace_id, 'member'))
  );

create policy "render_jobs: members read"
  on public.render_jobs for select to authenticated
  using (private.is_workspace_member(workspace_id));

revoke all on public.video_compositions, public.render_jobs from anon, authenticated;
grant select, delete on public.video_compositions to authenticated;
grant insert (id, workspace_id, project_id, name, spec, schema_version, width, height, fps, duration_in_frames)
  on public.video_compositions to authenticated;
grant update (name, spec, schema_version, width, height, fps, duration_in_frames)
  on public.video_compositions to authenticated;
grant select on public.render_jobs to authenticated;

-- ─── User-facing render RPCs ────────────────────────────────────────────────
-- Max concurrently queued/rendering jobs per workspace.
create or replace function private.max_active_render_jobs()
returns integer
language sql
immutable
set search_path = ''
as $$ select 3 $$;

create or replace function public.request_render_job(p_composition_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.video_compositions;
  active integer;
  job_id uuid;
begin
  select * into c from public.video_compositions where id = p_composition_id;
  if c.id is null then
    raise exception 'Composition not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(c.workspace_id, 'member');

  -- Serialise concurrent requests per workspace before counting.
  perform pg_advisory_xact_lock(hashtextextended(c.workspace_id::text, 42));
  select count(*) into active from public.render_jobs
   where workspace_id = c.workspace_id and status in ('queued', 'rendering');
  if active >= private.max_active_render_jobs() then
    raise exception 'Too many renders in progress for this workspace' using errcode = '54000';
  end if;

  insert into public.render_jobs (workspace_id, composition_id, composition_name, spec, width, height, fps, duration_in_frames, requested_by)
  values (c.workspace_id, c.id, c.name, c.spec, c.width, c.height, c.fps, c.duration_in_frames, (select auth.uid()))
  returning id into job_id;
  return job_id;
end;
$$;

create or replace function public.cancel_render_job(p_job_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.render_jobs where id = p_job_id;
  if ws is null then
    raise exception 'Render not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');

  update public.render_jobs
     set status = 'canceled', finished_at = now(), locked_at = null
   where id = p_job_id and status in ('queued', 'rendering');
  return found;
end;
$$;

-- ─── Worker RPCs (service role only) ────────────────────────────────────────
-- Claims the oldest runnable job. Jobs whose worker stopped heart-beating for
-- p_stale_seconds are retried up to 3 attempts, then failed.
create or replace function public.claim_render_job(p_worker_id text, p_stale_seconds integer default 900)
returns setof public.render_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_id uuid;
begin
  update public.render_jobs
     set status = 'failed', error = 'Render worker stopped responding.', finished_at = now(), locked_at = null
   where status = 'rendering' and attempts >= 3
     and locked_at < now() - make_interval(secs => p_stale_seconds);

  select id into job_id from public.render_jobs
   where status = 'queued'
      or (status = 'rendering' and attempts < 3 and locked_at < now() - make_interval(secs => p_stale_seconds))
   order by created_at, id
   for update skip locked
   limit 1;

  if job_id is null then
    return;
  end if;

  return query
    update public.render_jobs
       set status = 'rendering', attempts = attempts + 1, worker_id = left(p_worker_id, 100),
           locked_at = now(), started_at = coalesce(started_at, now()), progress = 0, error = null
     where id = job_id
    returning *;
end;
$$;

-- Heartbeat + progress. Returns false when the job was canceled or reassigned,
-- telling the worker to stop.
create or replace function public.update_render_job_progress(p_job_id uuid, p_worker_id text, p_progress real)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.render_jobs
     set progress = least(greatest(p_progress, 0), 1), locked_at = now()
   where id = p_job_id and worker_id = p_worker_id and status = 'rendering';
  return found;
end;
$$;

create or replace function public.complete_render_job(
  p_job_id uuid,
  p_worker_id text,
  p_output_path text,
  p_output_bytes bigint,
  p_render_ms integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.render_jobs where id = p_job_id;
  if p_output_path is null or split_part(p_output_path, '/', 1) <> ws::text then
    raise exception 'Output must be stored under the job''s workspace folder' using errcode = '22023';
  end if;

  update public.render_jobs
     set status = 'succeeded', progress = 1, output_path = p_output_path, output_bytes = p_output_bytes,
         render_ms = p_render_ms, finished_at = now(), locked_at = null, error = null
   where id = p_job_id and worker_id = p_worker_id and status = 'rendering';
  return found;
end;
$$;

create or replace function public.fail_render_job(p_job_id uuid, p_worker_id text, p_error text, p_retry boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.render_jobs
     set status = case when p_retry and attempts < 3 then 'queued'::public.render_job_status else 'failed' end,
         error = left(p_error, 1000),
         finished_at = case when p_retry and attempts < 3 then null else now() end,
         locked_at = null
   where id = p_job_id and worker_id = p_worker_id and status = 'rendering';
  return found;
end;
$$;

revoke all on function
  private.try_uuid(text),
  private.max_active_render_jobs(),
  public.request_render_job(uuid),
  public.cancel_render_job(uuid),
  public.claim_render_job(text, integer),
  public.update_render_job_progress(uuid, text, real),
  public.complete_render_job(uuid, text, text, bigint, integer),
  public.fail_render_job(uuid, text, text, boolean)
from public, anon, authenticated;

grant execute on function private.try_uuid(text), private.max_active_render_jobs() to authenticated, service_role;
grant execute on function public.request_render_job(uuid), public.cancel_render_job(uuid) to authenticated;
grant execute on function
  public.claim_render_job(text, integer),
  public.update_render_job_progress(uuid, text, real),
  public.complete_render_job(uuid, text, text, bigint, integer),
  public.fail_render_job(uuid, text, text, boolean)
to service_role;

-- ─── Storage: rendered outputs ──────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('renders', 'renders', false, 1073741824, array['video/mp4', 'image/png', 'text/vtt'])
on conflict (id) do nothing;

-- Members can read (and create signed URLs for) their workspace's renders.
-- Uploads happen only through the render worker's service role.
create policy "renders: members read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'renders'
    and private.is_workspace_member(private.try_uuid((storage.foldername(name))[1]))
  );
