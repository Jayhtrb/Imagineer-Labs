-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — AI Director (Phase 4)
--
-- director_sessions   one creative workflow (idea → concepts → storyboard →
--                     approved composition) inside a project
-- director_versions   immutable, numbered snapshots of the creative document.
--                     Every edit or regeneration appends a version; restoring
--                     appends a copy. Nothing is ever overwritten.
-- director_settings   per-workspace model chain (API Hub connection + model,
--                     in fallback order) and temperature
--
-- The Director never renders: approval creates an editable composition, and
-- rendering stays an explicit user action in the Video Engine.
-- Permissions: viewer = read · member = create/edit/approve · admin = AI settings.
-- ════════════════════════════════════════════════════════════════════════════

create type public.director_session_status as enum ('draft', 'approved', 'archived');

create table public.director_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  title text not null check (char_length(title) between 1 and 120),
  status public.director_session_status not null default 'draft',
  current_version_id uuid,
  approved_version_id uuid,
  composition_id uuid,
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint director_sessions_project_fk foreign key (project_id, workspace_id)
    references public.projects (id, workspace_id) on delete cascade,
  constraint director_sessions_composition_fk foreign key (composition_id, workspace_id)
    references public.video_compositions (id, workspace_id) on delete set null (composition_id)
);

create index director_sessions_workspace_idx on public.director_sessions (workspace_id, updated_at desc);

create trigger director_sessions_set_updated_at
  before update on public.director_sessions
  for each row execute function private.set_updated_at();

create table public.director_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  session_id uuid not null references public.director_sessions (id) on delete cascade,
  version_number integer not null check (version_number >= 1),
  parent_version_id uuid,
  kind text not null check (kind ~ '^[a-z][a-z_]{1,39}$'),
  summary text not null check (char_length(summary) between 1 and 200),
  document jsonb not null check (jsonb_typeof(document) = 'object' and pg_column_size(document) <= 1000000),
  -- Which model produced it (null for manual edits).
  generated_by text check (char_length(generated_by) <= 200),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  constraint director_versions_number_unique unique (session_id, version_number),
  constraint director_versions_id_session_unique unique (id, session_id)
);

create index director_versions_session_idx on public.director_versions (session_id, version_number desc);

alter table public.director_sessions
  add constraint director_sessions_current_fk foreign key (current_version_id, id)
    references public.director_versions (id, session_id) on delete set null (current_version_id),
  add constraint director_sessions_approved_fk foreign key (approved_version_id, id)
    references public.director_versions (id, session_id) on delete set null (approved_version_id);

create table public.director_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  -- [{ "connectionId": uuid | "mock", "model": text }] in fallback order
  model_chain jsonb not null default '[]' check (jsonb_typeof(model_chain) = 'array' and jsonb_array_length(model_chain) <= 5),
  temperature numeric(3, 2) check (temperature between 0 and 2),
  updated_by uuid references auth.users (id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now()
);

create trigger director_settings_set_updated_at
  before update on public.director_settings
  for each row execute function private.set_updated_at();

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.director_sessions enable row level security;
alter table public.director_versions enable row level security;
alter table public.director_settings enable row level security;

create policy "director_sessions: members read" on public.director_sessions for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "director_sessions: members create" on public.director_sessions for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));
create policy "director_sessions: members update" on public.director_sessions for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));
create policy "director_sessions: creators and admins delete" on public.director_sessions for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin') or (created_by = (select auth.uid()) and private.has_workspace_role(workspace_id, 'member')));

create policy "director_versions: members read" on public.director_versions for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "director_settings: members read" on public.director_settings for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "director_settings: admins insert" on public.director_settings for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'admin'));
create policy "director_settings: admins update" on public.director_settings for update to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'))
  with check (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.director_sessions, public.director_versions, public.director_settings from anon, authenticated;
grant select, delete on public.director_sessions to authenticated;
grant insert (id, workspace_id, project_id, title) on public.director_sessions to authenticated;
-- Status/version pointers change only through the RPCs below.
grant update (title) on public.director_sessions to authenticated;
grant select on public.director_versions to authenticated;
grant select on public.director_settings to authenticated;
grant insert (workspace_id, model_chain, temperature), update (model_chain, temperature) on public.director_settings to authenticated;

-- ─── RPCs ───────────────────────────────────────────────────────────────────
-- Appends a version. `p_parent_version_id` must be the session's current
-- version (optimistic concurrency): a stale edit fails instead of overwriting.
create or replace function public.append_director_version(
  p_session_id uuid,
  p_parent_version_id uuid,
  p_kind text,
  p_summary text,
  p_document jsonb,
  p_generated_by text default null
)
returns table (id uuid, version_number integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.director_sessions;
  next_number integer;
  new_id uuid;
begin
  select * into s from public.director_sessions where director_sessions.id = p_session_id for update;
  if s.id is null then
    raise exception 'Director session not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(s.workspace_id, 'member');
  if s.status = 'archived' then
    raise exception 'This session is archived' using errcode = '22023';
  end if;
  if s.current_version_id is distinct from p_parent_version_id then
    raise exception 'The session changed since you loaded it' using errcode = '40001';
  end if;

  select coalesce(max(v.version_number), 0) + 1 into next_number
    from public.director_versions v where v.session_id = p_session_id;

  insert into public.director_versions (workspace_id, session_id, version_number, parent_version_id, kind, summary, document, generated_by)
  values (s.workspace_id, p_session_id, next_number, p_parent_version_id, p_kind, left(p_summary, 200), p_document, left(p_generated_by, 200))
  returning director_versions.id into new_id;

  -- Editing after approval reopens the session (the approved version stays recorded).
  update public.director_sessions
     set current_version_id = new_id, status = 'draft'
   where director_sessions.id = p_session_id;

  return query select new_id, next_number;
end;
$$;

-- Records approval of the current version and the composition built from it.
create or replace function public.approve_director_version(p_session_id uuid, p_version_id uuid, p_composition_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.director_sessions;
begin
  select * into s from public.director_sessions where id = p_session_id for update;
  if s.id is null then
    raise exception 'Director session not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(s.workspace_id, 'member');
  if s.current_version_id is distinct from p_version_id then
    raise exception 'Only the current version can be approved' using errcode = '40001';
  end if;
  if not exists (select 1 from public.video_compositions c where c.id = p_composition_id and c.workspace_id = s.workspace_id) then
    raise exception 'Composition not found in this workspace' using errcode = '22023';
  end if;

  update public.director_sessions
     set status = 'approved', approved_version_id = p_version_id, composition_id = p_composition_id,
         approved_by = (select auth.uid()), approved_at = now()
   where id = p_session_id;
end;
$$;

create or replace function public.archive_director_session(p_session_id uuid, p_archived boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.director_sessions where id = p_session_id;
  if ws is null then
    raise exception 'Director session not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');
  update public.director_sessions
     set status = case when p_archived then 'archived'::public.director_session_status
                       when approved_version_id is not null and approved_version_id = current_version_id then 'approved'
                       else 'draft' end
   where id = p_session_id;
end;
$$;

revoke all on function
  public.append_director_version(uuid, uuid, text, text, jsonb, text),
  public.approve_director_version(uuid, uuid, uuid),
  public.archive_director_session(uuid, boolean)
from public, anon;
grant execute on function
  public.append_director_version(uuid, uuid, text, text, jsonb, text),
  public.approve_director_version(uuid, uuid, uuid),
  public.archive_director_session(uuid, boolean)
to authenticated;
