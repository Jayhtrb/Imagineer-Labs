-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Code Mode foundation (Phase 5): composition history
--
-- video_compositions.revision   increments on every content change. Writers
--                               send the revision they edited; a stale one is
--                               rejected (SQLSTATE 40001) instead of silently
--                               overwriting newer work.
-- composition_checkpoints       immutable snapshot of every replaced revision,
--                               taken automatically *before* the change lands
--                               (Creative Mode, Code Mode, AI assistant,
--                               scripts, narration, restores — every path).
-- save_composition()            the single write path used by the app
-- restore_composition_checkpoint()  rollback = a new revision that copies a
--                               checkpoint; the state it replaces is itself
--                               checkpointed, so rollbacks are undoable too.
--
-- Permissions follow compositions: viewer = read history · member = save and
-- restore. Checkpoints are written only by the trigger, never by clients.
-- ════════════════════════════════════════════════════════════════════════════

alter table public.video_compositions
  add column revision integer not null default 1 check (revision >= 1),
  add column last_change_source text not null default 'created'
    check (last_change_source ~ '^[a-z][a-z_]{1,31}$'),
  add column last_change_summary text check (char_length(last_change_summary) <= 200);

-- Lets creators label how a composition was made (e.g. the AI Director).
grant insert (last_change_source, last_change_summary) on public.video_compositions to authenticated;

create table public.composition_checkpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  composition_id uuid not null,
  -- The revision this snapshot holds, and how that revision was made.
  revision integer not null check (revision >= 1),
  source text not null check (source ~ '^[a-z][a-z_]{1,31}$'),
  summary text check (char_length(summary) <= 200),
  name text not null check (char_length(name) between 1 and 120),
  spec jsonb not null check (jsonb_typeof(spec) = 'object' and pg_column_size(spec) <= 2000000),
  width integer not null,
  height integer not null,
  fps smallint not null,
  duration_in_frames integer not null,
  -- Who made that revision, and when it was replaced (by whom).
  authored_by uuid references auth.users (id) on delete set null,
  authored_at timestamptz not null,
  replaced_by uuid references auth.users (id) on delete set null,
  replaced_at timestamptz not null default now(),
  constraint composition_checkpoints_composition_fk foreign key (composition_id, workspace_id)
    references public.video_compositions (id, workspace_id) on delete cascade,
  constraint composition_checkpoints_revision_unique unique (composition_id, revision)
);

create index composition_checkpoints_composition_idx
  on public.composition_checkpoints (composition_id, revision desc);
create index composition_checkpoints_workspace_idx on public.composition_checkpoints (workspace_id);

-- Retained checkpoints per composition (oldest are pruned beyond this).
create or replace function private.max_composition_checkpoints()
returns integer
language sql
immutable
set search_path = ''
as $$ select 200 $$;

-- ─── Revision + checkpoint triggers ─────────────────────────────────────────
-- BEFORE: bump the revision and stamp the change's source on content changes.
-- The source/summary come from transaction-local settings that
-- save_composition() sets; any other update path is labelled "edit".
create or replace function private.composition_revision_before()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  src text := nullif(current_setting('imagineer.change_source', true), '');
  summ text := nullif(current_setting('imagineer.change_summary', true), '');
begin
  if tg_op = 'INSERT' then
    new.revision := 1;
    new.last_change_source := coalesce(src, new.last_change_source, 'created');
    if src is not null then new.last_change_summary := left(summ, 200); end if;
    return new;
  end if;
  new.revision := old.revision;
  new.last_change_source := old.last_change_source;
  new.last_change_summary := old.last_change_summary;
  if new.spec is distinct from old.spec or new.name is distinct from old.name then
    new.revision := old.revision + 1;
    new.last_change_source := coalesce(src, 'edit');
    new.last_change_summary := left(summ, 200);
  end if;
  return new;
end;
$$;

create trigger video_compositions_revision
  before insert or update on public.video_compositions
  for each row execute function private.composition_revision_before();

-- AFTER: snapshot the replaced revision. Security definer because clients have
-- no write access to checkpoints at all.
create or replace function private.composition_checkpoint_after()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.revision = old.revision then
    return null;
  end if;
  insert into public.composition_checkpoints (
    workspace_id, composition_id, revision, source, summary, name, spec,
    width, height, fps, duration_in_frames, authored_by, authored_at, replaced_by
  ) values (
    old.workspace_id, old.id, old.revision, old.last_change_source, old.last_change_summary,
    old.name, old.spec, old.width, old.height, old.fps, old.duration_in_frames,
    old.updated_by, old.updated_at, (select auth.uid())
  )
  on conflict (composition_id, revision) do nothing;

  delete from public.composition_checkpoints c
   where c.composition_id = old.id
     and c.revision <= new.revision - 1 - private.max_composition_checkpoints();
  return null;
end;
$$;

create trigger video_compositions_checkpoint
  after update on public.video_compositions
  for each row execute function private.composition_checkpoint_after();

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.composition_checkpoints enable row level security;

create policy "composition_checkpoints: members read"
  on public.composition_checkpoints for select to authenticated
  using (private.is_workspace_member(workspace_id));

revoke all on public.composition_checkpoints from anon, authenticated;
grant select on public.composition_checkpoints to authenticated;

-- ─── RPCs ───────────────────────────────────────────────────────────────────
-- The app's write path. Rejects a stale p_expected_revision with 40001.
create or replace function public.save_composition(
  p_composition_id uuid,
  p_expected_revision integer,
  p_name text,
  p_spec jsonb,
  p_width integer,
  p_height integer,
  p_fps smallint,
  p_duration_in_frames integer,
  p_source text,
  p_summary text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.video_compositions;
  new_revision integer;
begin
  select * into c from public.video_compositions where id = p_composition_id for update;
  if c.id is null then
    raise exception 'Composition not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(c.workspace_id, 'member');
  if p_source is null or p_source !~ '^[a-z][a-z_]{1,31}$' then
    raise exception 'Invalid change source' using errcode = '22023';
  end if;
  if p_expected_revision is distinct from c.revision then
    raise exception 'The composition changed since you loaded it (now revision %)', c.revision
      using errcode = '40001';
  end if;

  perform set_config('imagineer.change_source', p_source, true);
  perform set_config('imagineer.change_summary', coalesce(left(p_summary, 200), ''), true);
  update public.video_compositions
     set name = p_name, spec = p_spec, width = p_width, height = p_height, fps = p_fps,
         duration_in_frames = p_duration_in_frames
   where id = p_composition_id
  returning revision into new_revision;
  perform set_config('imagineer.change_source', '', true);
  perform set_config('imagineer.change_summary', '', true);
  return new_revision;
end;
$$;

-- Rollback: copies a checkpoint forward as a new revision.
create or replace function public.restore_composition_checkpoint(
  p_checkpoint_id uuid,
  p_expected_revision integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  cp public.composition_checkpoints;
begin
  select * into cp from public.composition_checkpoints where id = p_checkpoint_id;
  if cp.id is null then
    raise exception 'Checkpoint not found' using errcode = 'P0002';
  end if;
  -- save_composition re-checks the role, the lock and the revision.
  return public.save_composition(
    cp.composition_id, p_expected_revision, cp.name, cp.spec, cp.width, cp.height, cp.fps,
    cp.duration_in_frames, 'restore', 'Restored revision ' || cp.revision
  );
end;
$$;

revoke execute on function
  public.save_composition(uuid, integer, text, jsonb, integer, integer, smallint, integer, text, text),
  public.restore_composition_checkpoint(uuid, integer)
from public, anon;
grant execute on function
  public.save_composition(uuid, integer, text, jsonb, integer, integer, smallint, integer, text, text),
  public.restore_composition_checkpoint(uuid, integer)
to authenticated;

-- ─── Renders record which revision they were made from ──────────────────────
alter table public.render_jobs add column composition_revision integer;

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

  perform pg_advisory_xact_lock(hashtextextended(c.workspace_id::text, 42));
  select count(*) into active from public.render_jobs
   where workspace_id = c.workspace_id and status in ('queued', 'rendering');
  if active >= private.max_active_render_jobs() then
    raise exception 'Too many renders in progress for this workspace' using errcode = '54000';
  end if;

  insert into public.render_jobs (workspace_id, composition_id, composition_name, spec, width, height, fps, duration_in_frames, requested_by, composition_revision)
  values (c.workspace_id, c.id, c.name, c.spec, c.width, c.height, c.fps, c.duration_in_frames, (select auth.uid()), c.revision)
  returning id into job_id;
  return job_id;
end;
$$;
