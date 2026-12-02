-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Video Analyzer (Phase 6)
--
-- reference_videos  imported reference videos: a private object in the
--                    `references` bucket plus its structural `probe`
--                    (ffmpeg/ffprobe: duration, resolution, fps, scene cuts,
--                    audio) and creative `insights` + actionable `guidance`
--                    (LLM: hooks, pacing, scenes, transitions, narration,
--                    visual patterns → production guidance).
--
-- Lifecycle: uploaded → probing (worker ffprobe) → probed → analyzed → failed
--
-- Permissions: viewer = read · member = import/analyze · admin = delete.
-- The render worker probes videos through service-role-only RPCs.
-- ════════════════════════════════════════════════════════════════════════════

create type public.reference_video_status as enum ('uploaded', 'probing', 'probed', 'analyzed', 'failed');

create table public.reference_videos (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  name text not null check (char_length(name) between 1 and 160),
  description text check (char_length(description) <= 2000),
  storage_path text not null check (char_length(storage_path) <= 500),
  mime_type text not null check (char_length(mime_type) <= 120),
  size_bytes bigint not null check (size_bytes >= 0),
  duration_seconds real check (duration_seconds >= 0),
  width integer check (width >= 0),
  height integer check (height >= 0),
  fps real check (fps >= 0),
  status public.reference_video_status not null default 'uploaded',
  upload_finalized_at timestamptz,
  probe jsonb check (probe is null or jsonb_typeof(probe) = 'object'),
  insights jsonb check (insights is null or jsonb_typeof(insights) = 'object'),
  guidance jsonb check (guidance is null or jsonb_typeof(guidance) = 'object'),
  error text check (char_length(error) <= 1000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index reference_videos_workspace_idx on public.reference_videos (workspace_id, created_at desc);
create index reference_videos_project_idx on public.reference_videos (project_id, created_at desc);
create index reference_videos_queue_idx on public.reference_videos (created_at) where status = 'uploaded';

create trigger reference_videos_set_updated_at
  before update on public.reference_videos
  for each row execute function private.set_updated_at();

-- A reference video may only be attached to a project in its own workspace
-- (mirrors the composite-FK invariant used by video_compositions). Raised as
-- foreign_key_violation so callers see it as a bad project reference.
create or replace function private.enforce_reference_project_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.project_id is not null and not exists (
    select 1 from public.projects p
    where p.id = new.project_id and p.workspace_id = new.workspace_id
  ) then
    raise exception 'reference video project must belong to the same workspace'
      using errcode = '23503';
  end if;
  return new;
end;
$$;

create trigger reference_videos_project_ws
  before insert or update of project_id, workspace_id on public.reference_videos
  for each row execute function private.enforce_reference_project_workspace();

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.reference_videos enable row level security;

create policy "reference_videos: members read"
  on public.reference_videos for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "reference_videos: members create"
  on public.reference_videos for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "reference_videos: members update"
  on public.reference_videos for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "reference_videos: admins delete"
  on public.reference_videos for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.reference_videos from anon, authenticated;
grant select, delete on public.reference_videos to authenticated;
grant insert (id, workspace_id, project_id, name, description, storage_path, mime_type, size_bytes, status, upload_finalized_at)
  on public.reference_videos to authenticated;
grant update (project_id, name, description, status, upload_finalized_at, insights, guidance, error)
  on public.reference_videos to authenticated;

-- ─── Worker RPCs (service role only) ────────────────────────────────────────
-- Claims the oldest uploaded video for structural probing.
create or replace function public.claim_reference_video(p_worker_id text)
returns setof public.reference_videos
language plpgsql
security definer
set search_path = ''
as $$
declare
  video_id uuid;
begin
  select id into video_id from public.reference_videos
   where status = 'uploaded' and upload_finalized_at is not null
   order by created_at, id
   for update skip locked
   limit 1;

  if video_id is null then
    return;
  end if;

  return query
    update public.reference_videos
       set status = 'probing'
     where id = video_id
    returning *;
end;
$$;

-- Stores the structural probe and marks the video ready for creative analysis.
create or replace function public.complete_reference_video_probe(
  p_video_id uuid,
  p_worker_id text,
  p_duration_seconds real,
  p_width integer,
  p_height integer,
  p_fps real,
  p_probe jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.reference_videos
     set status = 'probed',
         duration_seconds = p_duration_seconds,
         width = p_width,
         height = p_height,
         fps = p_fps,
         probe = p_probe,
         error = null
   where id = p_video_id and status = 'probing';
  return found;
end;
$$;

create or replace function public.fail_reference_video(p_video_id uuid, p_error text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.reference_videos
     set status = 'failed', error = left(p_error, 1000)
   where id = p_video_id and status = 'probing';
  return found;
end;
$$;

revoke all on function
  public.claim_reference_video(text),
  public.complete_reference_video_probe(uuid, text, real, integer, integer, real, jsonb),
  public.fail_reference_video(uuid, text)
from public, anon, authenticated;

grant execute on function
  public.claim_reference_video(text),
  public.complete_reference_video_probe(uuid, text, real, integer, integer, real, jsonb),
  public.fail_reference_video(uuid, text)
to service_role;

-- ─── Storage: reference videos ──────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('references', 'references', false, 1073741824,
        array['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska'])
on conflict (id) do nothing;

-- Members read their workspace's reference videos; the worker uploads via service role.
create policy "references: members read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'references'
    and private.is_workspace_member(private.try_uuid((storage.foldername(name))[1]))
  );

-- Files can only be written to the exact path the database is expecting, by a
-- member, while the reference is still awaiting its upload.
create policy "references: members upload expected files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'references'
    and exists (
      select 1 from public.reference_videos r
       where r.storage_path = objects.name
         and r.status = 'uploaded'
         and r.upload_finalized_at is null
         and private.has_workspace_role(r.workspace_id, 'member')
    )
  );
