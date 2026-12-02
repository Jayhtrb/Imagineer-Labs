-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Visual Asset Studio foundation (Phase 5.5, Increment 1)
--
-- assets                       the workspace asset library (images for now):
--                              uploads and generated files alike, one table,
--                              one private bucket. Files live at
--                              <workspace_id>/uploads|generated/<id>.<ext>.
-- visual_assets                one image *candidate* and its lifecycle:
--                              proposed → generating → generated → approved
--                              → attached, plus failed / rejected / archived.
--                              Carries the prompt, its source storyboard scene,
--                              provider/model, parameters and provenance.
-- visual_generation_attempts   every provider call: request snapshot, outcome,
--                              errors and the API Hub usage event it recorded.
-- visual_asset_events          append-only audit of every status change
--                              (who, when, from → to, attempt, note), written
--                              by a trigger — clients can't write or edit it.
-- storage: assets              private bucket; uploads only to paths the
--                              database expects, at the right lifecycle step.
--
-- Credentials always come from the API Hub (same-workspace composite keys).
-- Nothing here modifies compositions: "attached" records an explicit user
-- action taken elsewhere (Increment 2).
-- Permissions: viewer = read · member = propose, generate, review, upload.
-- ════════════════════════════════════════════════════════════════════════════

create type public.visual_asset_status as enum (
  'proposed', 'generating', 'generated', 'approved', 'attached', 'failed', 'rejected', 'archived'
);
create type public.asset_origin as enum ('upload', 'generated');
create type public.asset_status as enum ('pending', 'ready', 'archived');

-- Same-workspace composite references.
alter table public.director_sessions add constraint director_sessions_id_workspace_unique unique (id, workspace_id);

create or replace function private.valid_image_provider(value text)
returns boolean language sql immutable set search_path = '' as $$
  select value in ('openai', 'gemini', 'mock');
$$;

create or replace function private.image_extension(mime text)
returns text language sql immutable set search_path = '' as $$
  select case mime when 'image/png' then 'png' when 'image/jpeg' then 'jpg' when 'image/webp' then 'webp' end;
$$;

-- ─── Asset library ──────────────────────────────────────────────────────────
create table public.assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid,
  kind text not null default 'image' check (kind in ('image')),
  origin public.asset_origin not null,
  status public.asset_status not null default 'pending',
  name text not null check (char_length(name) between 1 and 200),
  storage_path text not null unique check (char_length(storage_path) <= 300),
  mime_type text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  byte_size bigint not null check (byte_size between 1 and 20971520),
  width integer not null check (width between 16 and 8192),
  height integer not null check (height between 16 and 8192),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint assets_id_workspace_unique unique (id, workspace_id),
  constraint assets_project_fk foreign key (project_id, workspace_id)
    references public.projects (id, workspace_id) on delete set null (project_id),
  constraint assets_path_in_workspace check (storage_path like workspace_id::text || '/%')
);

create index assets_workspace_idx on public.assets (workspace_id, created_at desc);
create index assets_project_idx on public.assets (project_id, created_at desc);

create trigger assets_set_updated_at
  before update on public.assets
  for each row execute function private.set_updated_at();

-- ─── Candidates ─────────────────────────────────────────────────────────────
create table public.visual_assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  -- Where the visual direction came from (AI Director storyboard scene).
  source_session_id uuid,
  source_version_id uuid,
  source_scene_id text check (source_scene_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  -- Candidates proposed together share a batch (one prompt, N images).
  batch_id uuid not null,
  candidate_index smallint not null check (candidate_index between 0 and 7),
  prompt text not null check (char_length(prompt) between 1 and 4000),
  negative_prompt text check (char_length(negative_prompt) <= 2000),
  aspect_ratio text not null check (aspect_ratio in ('1:1', '16:9', '9:16', '4:3', '3:4', '4:5', '3:2', '2:3')),
  output_format text not null default 'png' check (output_format in ('png', 'jpeg', 'webp')),
  quality text not null default 'standard' check (quality in ('draft', 'standard', 'high')),
  params jsonb not null default '{}' check (jsonb_typeof(params) = 'object' and pg_column_size(params) <= 8192),
  status public.visual_asset_status not null default 'proposed',
  provider text check (private.valid_image_provider(provider)),
  model text check (char_length(model) <= 200),
  credential_id uuid,
  current_attempt_id uuid,
  asset_id uuid,
  -- Provider-reported facts (request id, revised prompt, seed…). Never secrets.
  provenance jsonb not null default '{}' check (jsonb_typeof(provenance) = 'object' and pg_column_size(provenance) <= 16384),
  -- Only set when the provider's response states licence terms.
  licence jsonb check (licence is null or jsonb_typeof(licence) = 'object'),
  error_code text check (char_length(error_code) <= 40),
  error text check (char_length(error) <= 1000),
  attached_composition_id uuid,
  attached_revision integer check (attached_revision >= 1),
  attached_asset_key text check (attached_asset_key ~ '^[A-Za-z0-9_-]{1,64}$'),
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  review_note text check (char_length(review_note) <= 500),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status_changed_at timestamptz not null default now(),
  constraint visual_assets_id_workspace_unique unique (id, workspace_id),
  constraint visual_assets_batch_index_unique unique (batch_id, candidate_index),
  constraint visual_assets_project_fk foreign key (project_id, workspace_id)
    references public.projects (id, workspace_id) on delete cascade,
  constraint visual_assets_session_fk foreign key (source_session_id, workspace_id)
    references public.director_sessions (id, workspace_id) on delete set null (source_session_id),
  constraint visual_assets_version_fk foreign key (source_version_id, source_session_id)
    references public.director_versions (id, session_id) on delete set null (source_version_id),
  constraint visual_assets_credential_fk foreign key (credential_id, workspace_id)
    references public.api_credentials (id, workspace_id) on delete set null (credential_id),
  constraint visual_assets_asset_fk foreign key (asset_id, workspace_id)
    references public.assets (id, workspace_id) on delete restrict,
  constraint visual_assets_composition_fk foreign key (attached_composition_id, workspace_id)
    references public.video_compositions (id, workspace_id) on delete set null (attached_composition_id),
  -- A generated file exists from "generated" onwards (archived may be either).
  constraint visual_assets_file_when_generated check (
    status in ('proposed', 'generating', 'failed', 'archived') or asset_id is not null
  ),
  constraint visual_assets_attachment_when_attached check (
    status <> 'attached' or (attached_composition_id is not null and attached_revision is not null)
  )
);

create index visual_assets_project_idx on public.visual_assets (project_id, created_at desc);
create index visual_assets_workspace_idx on public.visual_assets (workspace_id, status);
create index visual_assets_scene_idx on public.visual_assets (source_session_id, source_scene_id);

-- ─── Generation attempts ────────────────────────────────────────────────────
create table public.visual_generation_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  batch_id uuid not null,
  provider text not null check (private.valid_image_provider(provider)),
  model text not null check (char_length(model) between 1 and 200),
  connection_provider public.ai_provider,
  credential_id uuid,
  -- Normalized request actually sent (prompt, size, candidates, quality…).
  request jsonb not null check (jsonb_typeof(request) = 'object' and pg_column_size(request) <= 16384),
  candidates_requested smallint not null check (candidates_requested between 1 and 8),
  candidates_returned smallint not null default 0 check (candidates_returned between 0 and 8),
  status text not null default 'running' check (status in ('running', 'succeeded', 'partial', 'failed')),
  images_billed integer not null default 0 check (images_billed >= 0),
  usage_event_id bigint references public.api_usage_events (id) on delete set null,
  error_code text check (char_length(error_code) <= 40),
  error text check (char_length(error) <= 1000),
  requested_by uuid references auth.users (id) on delete set null default auth.uid(),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint visual_attempts_project_fk foreign key (project_id, workspace_id)
    references public.projects (id, workspace_id) on delete cascade,
  constraint visual_attempts_credential_fk foreign key (credential_id, workspace_id)
    references public.api_credentials (id, workspace_id) on delete set null (credential_id)
);

create index visual_attempts_workspace_idx on public.visual_generation_attempts (workspace_id, started_at desc);
create index visual_attempts_batch_idx on public.visual_generation_attempts (batch_id, started_at desc);

alter table public.visual_assets
  add constraint visual_assets_attempt_fk foreign key (current_attempt_id)
    references public.visual_generation_attempts (id) on delete set null;

-- ─── Audit log ──────────────────────────────────────────────────────────────
create table public.visual_asset_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  visual_asset_id uuid not null references public.visual_assets (id) on delete cascade,
  from_status public.visual_asset_status,
  to_status public.visual_asset_status not null,
  attempt_id uuid,
  note text check (char_length(note) <= 500),
  actor uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index visual_asset_events_asset_idx on public.visual_asset_events (visual_asset_id, id);

-- ─── Lifecycle enforcement ──────────────────────────────────────────────────
-- The allowed transitions. packages/images/src/lifecycle.ts mirrors this table
-- and a unit test keeps the two identical.
create table private.visual_asset_transitions (
  from_status public.visual_asset_status not null,
  to_status public.visual_asset_status not null,
  primary key (from_status, to_status)
);
insert into private.visual_asset_transitions (from_status, to_status) values
  ('proposed', 'generating'),
  ('proposed', 'archived'),
  ('generating', 'generated'),
  ('generating', 'failed'),
  ('generated', 'approved'),
  ('generated', 'rejected'),
  ('generated', 'archived'),
  ('failed', 'generating'),
  ('failed', 'archived'),
  ('approved', 'attached'),
  ('approved', 'rejected'),
  ('approved', 'archived'),
  ('rejected', 'approved'),
  ('rejected', 'archived');

create or replace function private.visual_asset_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Ownership and provenance of the request are immutable.
  new.workspace_id := old.workspace_id;
  new.project_id := old.project_id;
  new.batch_id := old.batch_id;
  new.candidate_index := old.candidate_index;
  new.source_session_id := old.source_session_id;
  new.source_scene_id := old.source_scene_id;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  new.updated_at := now();
  if new.status is distinct from old.status then
    if not exists (
      select 1 from private.visual_asset_transitions t
       where t.from_status = old.status and t.to_status = new.status
    ) then
      raise exception 'A % asset can''t become %', old.status, new.status using errcode = '22023';
    end if;
    new.status_changed_at := now();
  end if;
  return new;
end;
$$;

create trigger visual_assets_before_update
  before update on public.visual_assets
  for each row execute function private.visual_asset_before_update();

-- Every status change (and creation) is logged. Security definer: clients have
-- no write access to the audit log.
create or replace function private.visual_asset_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.visual_asset_events (workspace_id, visual_asset_id, from_status, to_status, attempt_id, note, actor)
    values (
      new.workspace_id, new.id,
      case when tg_op = 'INSERT' then null else old.status end,
      new.status, new.current_attempt_id,
      nullif(left(current_setting('imagineer.visual_note', true), 500), ''),
      (select auth.uid())
    );
  end if;
  return null;
end;
$$;

create trigger visual_assets_audit
  after insert or update on public.visual_assets
  for each row execute function private.visual_asset_audit();

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.assets enable row level security;
alter table public.visual_assets enable row level security;
alter table public.visual_generation_attempts enable row level security;
alter table public.visual_asset_events enable row level security;

create policy "assets: members read" on public.assets for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "visual_assets: members read" on public.visual_assets for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "visual_attempts: members read" on public.visual_generation_attempts for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "visual_events: members read" on public.visual_asset_events for select to authenticated
  using (private.is_workspace_member(workspace_id));

-- Reads only: every write goes through the RPCs below.
revoke all on public.assets, public.visual_assets, public.visual_generation_attempts, public.visual_asset_events
  from anon, authenticated;
grant select on public.assets, public.visual_assets, public.visual_generation_attempts, public.visual_asset_events
  to authenticated;
revoke all on private.visual_asset_transitions from public, anon, authenticated;

-- ─── Asset uploads ──────────────────────────────────────────────────────────
-- Registers an upload the app has already validated (format, dimensions,
-- size, hash) and returns the only path the file may be stored at.
create or replace function public.create_asset_upload(
  p_workspace_id uuid,
  p_project_id uuid,
  p_name text,
  p_mime_type text,
  p_byte_size bigint,
  p_width integer,
  p_height integer,
  p_sha256 text
)
returns table (id uuid, storage_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id uuid := gen_random_uuid();
  path text;
begin
  perform private.require_workspace_role(p_workspace_id, 'member');
  if private.image_extension(p_mime_type) is null then
    raise exception 'Only PNG, JPEG and WebP images are accepted' using errcode = '22023';
  end if;
  path := p_workspace_id || '/uploads/' || new_id || '.' || private.image_extension(p_mime_type);
  insert into public.assets (id, workspace_id, project_id, origin, status, name, storage_path, mime_type, byte_size, width, height, sha256)
  values (new_id, p_workspace_id, p_project_id, 'upload', 'pending', left(p_name, 200), path, p_mime_type, p_byte_size, p_width, p_height, p_sha256);
  return query select new_id, path;
end;
$$;

-- Marks an upload ready once the object exists and matches what was registered.
create or replace function public.complete_asset_upload(p_asset_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.assets;
  meta jsonb;
begin
  select * into a from public.assets where assets.id = p_asset_id for update;
  if a.id is null then
    raise exception 'Asset not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(a.workspace_id, 'member');
  if a.status <> 'pending' or a.origin <> 'upload' then
    return false;
  end if;
  select o.metadata into meta from storage.objects o where o.bucket_id = 'assets' and o.name = a.storage_path;
  if not found then
    raise exception 'The file has not been uploaded' using errcode = '22023';
  end if;
  if meta is not null and (
    (meta ? 'size' and (meta->>'size')::bigint <> a.byte_size)
    or (meta ? 'mimetype' and meta->>'mimetype' <> a.mime_type)
  ) then
    raise exception 'The stored file does not match the registered upload' using errcode = '22023';
  end if;
  update public.assets set status = 'ready' where assets.id = p_asset_id;
  return true;
end;
$$;

-- ─── Visual asset lifecycle RPCs ────────────────────────────────────────────
create or replace function private.max_running_visual_attempts()
returns integer language sql immutable set search_path = '' as $$ select 4 $$;

-- Creates N proposed candidates for one prompt.
create or replace function public.propose_visual_assets(
  p_project_id uuid,
  p_prompt text,
  p_negative_prompt text,
  p_aspect_ratio text,
  p_candidates integer,
  p_output_format text default 'png',
  p_quality text default 'standard',
  p_params jsonb default '{}',
  p_source_session_id uuid default null,
  p_source_version_id uuid default null,
  p_source_scene_id text default null
)
returns setof uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  proj public.projects;
  sess public.director_sessions;
  batch uuid := gen_random_uuid();
  i integer;
  new_id uuid;
begin
  select * into proj from public.projects where id = p_project_id;
  if proj.id is null then
    raise exception 'Project not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(proj.workspace_id, 'member');
  if p_candidates is null or p_candidates < 1 or p_candidates > 8 then
    raise exception 'Request between 1 and 8 candidates' using errcode = '22023';
  end if;
  if p_source_session_id is not null then
    select * into sess from public.director_sessions where id = p_source_session_id;
    if sess.id is null or sess.project_id <> proj.id then
      raise exception 'The storyboard belongs to another project' using errcode = '22023';
    end if;
  elsif p_source_version_id is not null or p_source_scene_id is not null then
    raise exception 'A source scene needs its storyboard session' using errcode = '22023';
  end if;

  perform set_config('imagineer.visual_note', 'Proposed', true);
  for i in 0 .. p_candidates - 1 loop
    insert into public.visual_assets (workspace_id, project_id, source_session_id, source_version_id, source_scene_id,
      batch_id, candidate_index, prompt, negative_prompt, aspect_ratio, output_format, quality, params)
    values (proj.workspace_id, proj.id, p_source_session_id, p_source_version_id, p_source_scene_id,
      batch, i, p_prompt, nullif(trim(p_negative_prompt), ''), p_aspect_ratio, coalesce(p_output_format, 'png'),
      coalesce(p_quality, 'standard'), coalesce(p_params, '{}'))
    returning id into new_id;
    return next new_id;
  end loop;
  perform set_config('imagineer.visual_note', '', true);
end;
$$;

-- Edits the prompt of candidates that haven't been generated yet (or failed).
create or replace function public.update_visual_prompt(
  p_batch_id uuid,
  p_prompt text,
  p_negative_prompt text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
  n integer;
begin
  select workspace_id into ws from public.visual_assets where batch_id = p_batch_id limit 1;
  if ws is null then
    raise exception 'Candidates not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');
  if exists (select 1 from public.visual_assets where batch_id = p_batch_id and status not in ('proposed', 'failed', 'archived')) then
    raise exception 'Generated candidates keep the prompt they were made from' using errcode = '22023';
  end if;
  update public.visual_assets set prompt = p_prompt, negative_prompt = nullif(trim(p_negative_prompt), '')
   where batch_id = p_batch_id and status in ('proposed', 'failed');
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Starts one provider call for candidates of the same batch.
create or replace function public.start_visual_generation(
  p_visual_asset_ids uuid[],
  p_provider text,
  p_model text,
  p_request jsonb,
  p_connection_provider public.ai_provider default null,
  p_credential_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
  proj uuid;
  batch uuid;
  n integer;
  cred public.api_credentials;
  running integer;
  attempt uuid;
begin
  n := coalesce(array_length(p_visual_asset_ids, 1), 0);
  if n < 1 or n > 8 then
    raise exception 'Generate between 1 and 8 candidates at a time' using errcode = '22023';
  end if;
  select min(workspace_id::text)::uuid, min(project_id::text)::uuid, min(batch_id::text)::uuid
    into ws, proj, batch
    from public.visual_assets where id = any (p_visual_asset_ids);
  if ws is null then
    raise exception 'Candidates not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');
  if (select count(distinct (workspace_id, batch_id)) from public.visual_assets where id = any (p_visual_asset_ids)) <> 1
     or (select count(*) from public.visual_assets where id = any (p_visual_asset_ids)) <> n then
    raise exception 'Candidates must come from one proposal' using errcode = '22023';
  end if;
  if exists (select 1 from public.visual_assets where id = any (p_visual_asset_ids) and status not in ('proposed', 'failed')) then
    raise exception 'Only proposed or failed candidates can be generated' using errcode = '22023';
  end if;
  if not private.valid_image_provider(p_provider) then
    raise exception 'Unknown image provider' using errcode = '22023';
  end if;
  if p_credential_id is not null then
    select * into cred from public.api_credentials where id = p_credential_id;
    if cred.id is null or cred.workspace_id <> ws or cred.provider is distinct from p_connection_provider
       or p_connection_provider::text <> p_provider then
      raise exception 'Connection does not belong to this workspace' using errcode = '42501';
    end if;
  elsif p_provider <> 'mock' then
    raise exception 'A connection is required for this provider' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('visual:' || ws::text, 11));
  select count(*) into running from public.visual_generation_attempts
   where workspace_id = ws and status = 'running' and started_at > now() - interval '10 minutes';
  if running >= private.max_running_visual_attempts() then
    raise exception 'Too many image generations in progress' using errcode = '54000';
  end if;

  insert into public.visual_generation_attempts (workspace_id, project_id, batch_id, provider, model, connection_provider,
    credential_id, request, candidates_requested)
  values (ws, proj, batch, p_provider, p_model, p_connection_provider, p_credential_id, coalesce(p_request, '{}'), n)
  returning id into attempt;

  perform set_config('imagineer.visual_note', 'Generation started', true);
  update public.visual_assets
     set status = 'generating', provider = p_provider, model = p_model, credential_id = p_credential_id,
         current_attempt_id = attempt, error = null, error_code = null
   where id = any (p_visual_asset_ids);
  perform set_config('imagineer.visual_note', '', true);
  return attempt;
end;
$$;

-- Records one generated image (already validated and uploaded by the app).
create or replace function public.complete_visual_candidate(
  p_visual_asset_id uuid,
  p_attempt_id uuid,
  p_mime_type text,
  p_byte_size bigint,
  p_width integer,
  p_height integer,
  p_sha256 text,
  p_provenance jsonb default '{}',
  p_licence jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.visual_assets;
  path text;
  new_asset uuid;
begin
  select * into v from public.visual_assets where id = p_visual_asset_id for update;
  if v.id is null then
    raise exception 'Candidate not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(v.workspace_id, 'member');
  if v.status <> 'generating' or v.current_attempt_id is distinct from p_attempt_id then
    raise exception 'This candidate is not waiting for that generation' using errcode = '22023';
  end if;
  if private.image_extension(p_mime_type) is null then
    raise exception 'Only PNG, JPEG and WebP images are accepted' using errcode = '22023';
  end if;
  path := v.workspace_id || '/generated/' || v.id || '.' || private.image_extension(p_mime_type);
  if not exists (select 1 from storage.objects o where o.bucket_id = 'assets' and o.name = path) then
    raise exception 'The image has not been stored' using errcode = '22023';
  end if;

  insert into public.assets (workspace_id, project_id, origin, status, name, storage_path, mime_type, byte_size, width, height, sha256)
  values (v.workspace_id, v.project_id, 'generated', 'ready', left('Generated: ' || v.prompt, 200), path,
    p_mime_type, p_byte_size, p_width, p_height, p_sha256)
  returning id into new_asset;

  perform set_config('imagineer.visual_note', 'Image generated', true);
  update public.visual_assets
     set status = 'generated', asset_id = new_asset, provenance = coalesce(p_provenance, '{}'), licence = p_licence
   where id = v.id;
  perform set_config('imagineer.visual_note', '', true);
  return new_asset;
end;
$$;

-- Closes an attempt: candidates that didn't get an image fail; usage is linked.
create or replace function public.finish_visual_attempt(
  p_attempt_id uuid,
  p_images_billed integer default 0,
  p_usage_event_id bigint default null,
  p_error_code text default null,
  p_error text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.visual_generation_attempts;
  returned integer;
  outcome text;
begin
  select * into a from public.visual_generation_attempts where id = p_attempt_id for update;
  if a.id is null then
    raise exception 'Attempt not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(a.workspace_id, 'member');
  if a.status <> 'running' then
    return a.status;
  end if;
  if p_usage_event_id is not null and not exists (
    select 1 from public.api_usage_events e where e.id = p_usage_event_id and e.workspace_id = a.workspace_id
  ) then
    raise exception 'Usage event belongs to another workspace' using errcode = '42501';
  end if;

  perform set_config('imagineer.visual_note', left(coalesce(p_error, 'The provider returned no image for this candidate'), 500), true);
  update public.visual_assets
     set status = 'failed', error_code = left(coalesce(p_error_code, 'not_returned'), 40),
         error = left(coalesce(p_error, 'The provider returned no image for this candidate.'), 1000)
   where current_attempt_id = p_attempt_id and status = 'generating';
  perform set_config('imagineer.visual_note', '', true);

  select count(*) into returned from public.visual_assets
   where current_attempt_id = p_attempt_id and status = 'generated';
  outcome := case when returned = 0 then 'failed' when returned < a.candidates_requested then 'partial' else 'succeeded' end;
  update public.visual_generation_attempts
     set status = outcome, candidates_returned = returned, images_billed = greatest(coalesce(p_images_billed, 0), 0),
         usage_event_id = p_usage_event_id, error_code = left(p_error_code, 40), error = left(p_error, 1000),
         completed_at = now()
   where id = p_attempt_id;
  return outcome;
end;
$$;

-- Approve or reject a generated candidate (members; viewers cannot).
create or replace function public.review_visual_asset(p_visual_asset_id uuid, p_decision text, p_note text default null)
returns public.visual_asset_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.visual_assets;
  target public.visual_asset_status;
begin
  select * into v from public.visual_assets where id = p_visual_asset_id for update;
  if v.id is null then
    raise exception 'Candidate not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(v.workspace_id, 'member');
  target := case p_decision when 'approve' then 'approved' when 'reject' then 'rejected' end;
  if target is null then
    raise exception 'Decision must be approve or reject' using errcode = '22023';
  end if;
  if target = 'approved' and not exists (
    select 1 from public.assets x where x.id = v.asset_id and x.status = 'ready'
  ) then
    raise exception 'Only candidates with a stored image can be approved' using errcode = '22023';
  end if;
  perform set_config('imagineer.visual_note', left(coalesce(nullif(trim(p_note), ''), initcap(p_decision) || 'd'), 500), true);
  update public.visual_assets
     set status = target, reviewed_by = (select auth.uid()), reviewed_at = now(), review_note = left(nullif(trim(p_note), ''), 500)
   where id = v.id;
  perform set_config('imagineer.visual_note', '', true);
  return target;
end;
$$;

create or replace function public.archive_visual_asset(p_visual_asset_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.visual_assets where id = p_visual_asset_id;
  if ws is null then
    raise exception 'Candidate not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');
  perform set_config('imagineer.visual_note', left(coalesce(nullif(trim(p_note), ''), 'Archived'), 500), true);
  update public.visual_assets set status = 'archived' where id = p_visual_asset_id;
  perform set_config('imagineer.visual_note', '', true);
end;
$$;

-- Records that a user explicitly inserted an approved asset into a composition
-- revision. It does not change the composition itself.
create or replace function public.record_visual_asset_attachment(
  p_visual_asset_id uuid,
  p_composition_id uuid,
  p_composition_revision integer,
  p_asset_key text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.visual_assets;
  c public.video_compositions;
begin
  select * into v from public.visual_assets where id = p_visual_asset_id for update;
  if v.id is null then
    raise exception 'Candidate not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(v.workspace_id, 'member');
  select * into c from public.video_compositions where id = p_composition_id;
  if c.id is null or c.workspace_id <> v.workspace_id then
    raise exception 'Composition not found in this workspace' using errcode = '42501';
  end if;
  if p_composition_revision is null or p_composition_revision < 1 or p_composition_revision > c.revision then
    raise exception 'That composition revision does not exist' using errcode = '22023';
  end if;
  perform set_config('imagineer.visual_note', 'Attached to ' || left(c.name, 80) || ' r' || p_composition_revision, true);
  update public.visual_assets
     set status = 'attached', attached_composition_id = c.id, attached_revision = p_composition_revision,
         attached_asset_key = p_asset_key
   where id = v.id;
  perform set_config('imagineer.visual_note', '', true);
end;
$$;

revoke execute on function
  public.create_asset_upload(uuid, uuid, text, text, bigint, integer, integer, text),
  public.complete_asset_upload(uuid),
  public.propose_visual_assets(uuid, text, text, text, integer, text, text, jsonb, uuid, uuid, text),
  public.update_visual_prompt(uuid, text, text),
  public.start_visual_generation(uuid[], text, text, jsonb, public.ai_provider, uuid),
  public.complete_visual_candidate(uuid, uuid, text, bigint, integer, integer, text, jsonb, jsonb),
  public.finish_visual_attempt(uuid, integer, bigint, text, text),
  public.review_visual_asset(uuid, text, text),
  public.archive_visual_asset(uuid, text),
  public.record_visual_asset_attachment(uuid, uuid, integer, text)
from public, anon;
grant execute on function
  public.create_asset_upload(uuid, uuid, text, text, bigint, integer, integer, text),
  public.complete_asset_upload(uuid),
  public.propose_visual_assets(uuid, text, text, text, integer, text, text, jsonb, uuid, uuid, text),
  public.update_visual_prompt(uuid, text, text),
  public.start_visual_generation(uuid[], text, text, jsonb, public.ai_provider, uuid),
  public.complete_visual_candidate(uuid, uuid, text, bigint, integer, integer, text, jsonb, jsonb),
  public.finish_visual_attempt(uuid, integer, bigint, text, text),
  public.review_visual_asset(uuid, text, text),
  public.archive_visual_asset(uuid, text),
  public.record_visual_asset_attachment(uuid, uuid, integer, text)
to authenticated;
grant execute on function private.valid_image_provider(text), private.image_extension(text),
  private.max_running_visual_attempts() to authenticated, service_role;

-- ─── Storage: the asset library bucket ──────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('assets', 'assets', false, 20971520, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

create policy "assets: members read files" on storage.objects for select to authenticated
  using (bucket_id = 'assets' and private.is_workspace_member(private.try_uuid((storage.foldername(objects.name))[1])));

-- Files can only be written to a path the database is expecting, by a member,
-- at the right moment: a pending upload, or a candidate that is generating.
-- No updates or deletes from clients.
create policy "assets: members upload expected files" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'assets'
    and (
      exists (
        select 1 from public.assets a
         -- Qualified: assets also has a "name" column (the display name).
         where a.storage_path = objects.name and a.status = 'pending' and a.origin = 'upload'
           and private.has_workspace_role(a.workspace_id, 'member')
      )
      or exists (
        select 1 from public.visual_assets v
         where v.status = 'generating'
           and objects.name in (v.workspace_id || '/generated/' || v.id || '.png',
                        v.workspace_id || '/generated/' || v.id || '.jpg',
                        v.workspace_id || '/generated/' || v.id || '.webp')
           and private.has_workspace_role(v.workspace_id, 'member')
      )
    )
  );

-- ─── Usage ledger: image counts ─────────────────────────────────────────────
-- Image generations are recorded with unit 'images' (count in output_tokens).
-- No image prices are seeded; events stay unpriced (cost_usd null) unless a
-- per-image price is configured in a later increment.
alter table public.api_usage_events drop constraint api_usage_events_unit_check;
alter table public.api_usage_events
  add constraint api_usage_events_unit_check check (unit in ('tokens', 'characters', 'seconds', 'images'));
alter table public.api_model_pricing drop constraint api_model_pricing_unit_check;
alter table public.api_model_pricing
  add constraint api_model_pricing_unit_check check (unit in ('tokens', 'characters', 'seconds', 'images'));
