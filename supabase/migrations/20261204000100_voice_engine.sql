-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Voice Engine foundation
--
-- voice_characters     a project's cast: each character keeps its voice
--                      (provider, connection, voice id, model, settings)
-- narration_segments   scripts placed on a composition/scene (voiceover or
--                      dialogue), optionally spoken by a character
-- voice_generations    immutable history of generated takes: script, provider,
--                      model, voice and settings snapshots + audio metadata.
--                      Regeneration adds a take; the segment points at the
--                      selected one, so changing providers never breaks
--                      existing compositions.
-- storage: voice       private bucket, <workspace_id>/<segment_id>/<generation_id>.wav
--
-- Provider credentials always come from the API Hub (`api_credentials`) and
-- must belong to the same workspace (composite foreign keys).
-- Permissions: viewer = read · member = write scripts and generate.
-- ════════════════════════════════════════════════════════════════════════════

create type public.voice_generation_status as enum ('generating', 'succeeded', 'failed');

-- Same-workspace composite references.
alter table public.api_credentials add constraint api_credentials_id_workspace_unique unique (id, workspace_id);
alter table public.video_compositions add constraint video_compositions_id_workspace_unique unique (id, workspace_id);

create or replace function private.valid_voice_provider(value text)
returns boolean language sql immutable set search_path = '' as $$
  select value in ('elevenlabs', 'openai_speech', 'mock');
$$;

-- ─── Characters ─────────────────────────────────────────────────────────────
create table public.voice_characters (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  voice_provider text not null check (private.valid_voice_provider(voice_provider)),
  credential_id uuid,
  voice_id text not null check (char_length(voice_id) between 1 and 200),
  voice_name text check (char_length(voice_name) <= 200),
  model_id text check (char_length(model_id) <= 100),
  language text check (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'),
  settings jsonb not null default '{}' check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) <= 8192),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint voice_characters_id_workspace_unique unique (id, workspace_id),
  constraint voice_characters_name_unique unique (project_id, name),
  constraint voice_characters_project_fk foreign key (project_id, workspace_id)
    references public.projects (id, workspace_id) on delete cascade,
  constraint voice_characters_credential_fk foreign key (credential_id, workspace_id)
    references public.api_credentials (id, workspace_id) on delete set null (credential_id)
);

create trigger voice_characters_set_updated_at
  before update on public.voice_characters
  for each row execute function private.set_updated_at();

-- ─── Narration segments ─────────────────────────────────────────────────────
create table public.narration_segments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  composition_id uuid,
  scene_id text check (scene_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  role text not null default 'voiceover' check (role in ('voiceover', 'dialogue')),
  character_id uuid,
  script text not null check (char_length(script) between 1 and 5000),
  language text check (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'),
  position integer not null default 0,
  -- Voice used when no character is set.
  voice_provider text check (voice_provider is null or private.valid_voice_provider(voice_provider)),
  credential_id uuid,
  voice_id text check (char_length(voice_id) <= 200),
  voice_name text check (char_length(voice_name) <= 200),
  model_id text check (char_length(model_id) <= 100),
  settings jsonb not null default '{}' check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) <= 8192),
  current_generation_id uuid,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint narration_segments_project_fk foreign key (project_id, workspace_id)
    references public.projects (id, workspace_id) on delete cascade,
  constraint narration_segments_composition_fk foreign key (composition_id, workspace_id)
    references public.video_compositions (id, workspace_id) on delete set null (composition_id),
  constraint narration_segments_character_fk foreign key (character_id, workspace_id)
    references public.voice_characters (id, workspace_id) on delete set null (character_id),
  constraint narration_segments_credential_fk foreign key (credential_id, workspace_id)
    references public.api_credentials (id, workspace_id) on delete set null (credential_id),
  constraint narration_segments_voice_source check (
    character_id is not null or (voice_provider is not null and voice_id is not null)
  )
);

create index narration_segments_composition_idx on public.narration_segments (composition_id, scene_id, position);
create index narration_segments_project_idx on public.narration_segments (project_id);

create trigger narration_segments_set_updated_at
  before update on public.narration_segments
  for each row execute function private.set_updated_at();

-- ─── Generations (immutable takes) ──────────────────────────────────────────
create table public.voice_generations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  segment_id uuid not null references public.narration_segments (id) on delete cascade,
  status public.voice_generation_status not null default 'generating',
  voice_provider text not null check (private.valid_voice_provider(voice_provider)),
  connection_provider public.ai_provider,
  credential_id uuid references public.api_credentials (id) on delete set null,
  model_id text check (char_length(model_id) <= 100),
  voice_id text not null check (char_length(voice_id) between 1 and 200),
  voice_name text check (char_length(voice_name) <= 200),
  language text,
  settings jsonb not null default '{}' check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) <= 8192),
  script text not null check (char_length(script) between 1 and 5000),
  storage_path text check (char_length(storage_path) <= 300),
  mime_type text check (mime_type in ('audio/wav', 'audio/mpeg')),
  duration_ms integer check (duration_ms > 0),
  sample_rate integer check (sample_rate > 0),
  characters integer check (characters >= 0),
  words jsonb check (words is null or (jsonb_typeof(words) = 'array' and pg_column_size(words) <= 500000)),
  timing_source text check (timing_source in ('provider', 'estimated')),
  warnings jsonb not null default '[]' check (jsonb_typeof(warnings) = 'array'),
  error text check (char_length(error) <= 1000),
  error_code text check (char_length(error_code) <= 40),
  requested_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint voice_generations_id_segment_unique unique (id, segment_id)
);

create index voice_generations_segment_idx on public.voice_generations (segment_id, created_at desc);
create index voice_generations_workspace_idx on public.voice_generations (workspace_id, created_at desc);

-- The selected take must belong to the segment.
alter table public.narration_segments
  add constraint narration_segments_current_generation_fk foreign key (current_generation_id, id)
  references public.voice_generations (id, segment_id) on delete set null (current_generation_id);

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.voice_characters enable row level security;
alter table public.narration_segments enable row level security;
alter table public.voice_generations enable row level security;

create policy "voice_characters: members read" on public.voice_characters for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "voice_characters: members write" on public.voice_characters for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));
create policy "voice_characters: members update" on public.voice_characters for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));
create policy "voice_characters: members delete" on public.voice_characters for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'member'));

create policy "narration_segments: members read" on public.narration_segments for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "narration_segments: members write" on public.narration_segments for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));
create policy "narration_segments: members update" on public.narration_segments for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));
create policy "narration_segments: members delete" on public.narration_segments for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'member'));

create policy "voice_generations: members read" on public.voice_generations for select to authenticated
  using (private.is_workspace_member(workspace_id));

revoke all on public.voice_characters, public.narration_segments, public.voice_generations from anon, authenticated;
grant select, delete on public.voice_characters, public.narration_segments to authenticated;
grant insert (id, workspace_id, project_id, name, voice_provider, credential_id, voice_id, voice_name, model_id, language, settings),
  update (name, voice_provider, credential_id, voice_id, voice_name, model_id, language, settings)
  on public.voice_characters to authenticated;
grant insert (id, workspace_id, project_id, composition_id, scene_id, role, character_id, script, language, position,
              voice_provider, credential_id, voice_id, voice_name, model_id, settings),
  update (composition_id, scene_id, role, character_id, script, language, position,
          voice_provider, credential_id, voice_id, voice_name, model_id, settings)
  on public.narration_segments to authenticated;
grant select on public.voice_generations to authenticated;

-- ─── Generation lifecycle RPCs ──────────────────────────────────────────────
create or replace function private.max_active_voice_generations()
returns integer language sql immutable set search_path = '' as $$ select 5 $$;

create or replace function public.start_voice_generation(
  p_segment_id uuid,
  p_voice_provider text,
  p_voice_id text,
  p_script text,
  p_connection_provider public.ai_provider default null,
  p_credential_id uuid default null,
  p_model_id text default null,
  p_voice_name text default null,
  p_language text default null,
  p_settings jsonb default '{}'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  seg public.narration_segments;
  cred public.api_credentials;
  active integer;
  gen_id uuid;
begin
  select * into seg from public.narration_segments where id = p_segment_id;
  if seg.id is null then
    raise exception 'Narration segment not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(seg.workspace_id, 'member');

  if p_credential_id is not null then
    select * into cred from public.api_credentials where id = p_credential_id;
    if cred.id is null or cred.workspace_id <> seg.workspace_id or cred.provider is distinct from p_connection_provider then
      raise exception 'Connection does not belong to this workspace' using errcode = '42501';
    end if;
  elsif p_voice_provider <> 'mock' then
    raise exception 'A connection is required for this voice provider' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('voice:' || seg.workspace_id::text, 7));
  select count(*) into active from public.voice_generations
   where workspace_id = seg.workspace_id and status = 'generating' and created_at > now() - interval '10 minutes';
  if active >= private.max_active_voice_generations() then
    raise exception 'Too many voice generations in progress' using errcode = '54000';
  end if;

  insert into public.voice_generations (workspace_id, segment_id, voice_provider, connection_provider, credential_id,
    model_id, voice_id, voice_name, language, settings, script)
  values (seg.workspace_id, seg.id, p_voice_provider, p_connection_provider, p_credential_id,
    p_model_id, p_voice_id, p_voice_name, p_language, coalesce(p_settings, '{}'), p_script)
  returning id into gen_id;
  return gen_id;
end;
$$;

create or replace function public.complete_voice_generation(
  p_generation_id uuid,
  p_storage_path text,
  p_mime_type text,
  p_duration_ms integer,
  p_sample_rate integer,
  p_characters integer,
  p_words jsonb,
  p_timing_source text,
  p_warnings jsonb default '[]',
  p_select boolean default true
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  gen public.voice_generations;
begin
  select * into gen from public.voice_generations where id = p_generation_id;
  if gen.id is null then
    raise exception 'Generation not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(gen.workspace_id, 'member');
  if p_storage_path is distinct from (gen.workspace_id || '/' || gen.segment_id || '/' || gen.id || '.wav') then
    raise exception 'Audio must be stored at the generation''s own path' using errcode = '22023';
  end if;

  update public.voice_generations
     set status = 'succeeded', storage_path = p_storage_path, mime_type = p_mime_type, duration_ms = p_duration_ms,
         sample_rate = p_sample_rate, characters = p_characters, words = p_words, timing_source = p_timing_source,
         warnings = coalesce(p_warnings, '[]'), completed_at = now(), error = null, error_code = null
   where id = p_generation_id and status = 'generating';
  if not found then
    return false;
  end if;
  if p_select then
    update public.narration_segments set current_generation_id = p_generation_id where id = gen.segment_id;
  end if;
  return true;
end;
$$;

create or replace function public.fail_voice_generation(p_generation_id uuid, p_error text, p_error_code text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.voice_generations where id = p_generation_id;
  if ws is null then
    raise exception 'Generation not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');
  update public.voice_generations
     set status = 'failed', error = left(p_error, 1000), error_code = left(p_error_code, 40), completed_at = now()
   where id = p_generation_id and status = 'generating';
  return found;
end;
$$;

-- Pick a previous take for the segment.
create or replace function public.select_voice_generation(p_segment_id uuid, p_generation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.narration_segments where id = p_segment_id;
  if ws is null then
    raise exception 'Narration segment not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');
  if not exists (select 1 from public.voice_generations where id = p_generation_id and segment_id = p_segment_id and status = 'succeeded') then
    raise exception 'That take is not available' using errcode = '22023';
  end if;
  update public.narration_segments set current_generation_id = p_generation_id where id = p_segment_id;
end;
$$;

revoke all on function
  private.valid_voice_provider(text),
  private.max_active_voice_generations(),
  public.start_voice_generation(uuid, text, text, text, public.ai_provider, uuid, text, text, text, jsonb),
  public.complete_voice_generation(uuid, text, text, integer, integer, integer, jsonb, text, jsonb, boolean),
  public.fail_voice_generation(uuid, text, text),
  public.select_voice_generation(uuid, uuid)
from public, anon;
grant execute on function private.valid_voice_provider(text), private.max_active_voice_generations() to authenticated, service_role;
grant execute on function
  public.start_voice_generation(uuid, text, text, text, public.ai_provider, uuid, text, text, text, jsonb),
  public.complete_voice_generation(uuid, text, text, integer, integer, integer, jsonb, text, jsonb, boolean),
  public.fail_voice_generation(uuid, text, text),
  public.select_voice_generation(uuid, uuid)
to authenticated;

-- ─── Usage units (characters for TTS) ───────────────────────────────────────
alter table public.api_usage_events
  add column unit text not null default 'tokens' check (unit in ('tokens', 'characters', 'seconds'));
alter table public.api_model_pricing
  add column unit text not null default 'tokens' check (unit in ('tokens', 'characters', 'seconds'));
grant insert (unit) on public.api_usage_events to authenticated;

drop function public.api_usage_summary(uuid, timestamptz);
create function public.api_usage_summary(p_workspace_id uuid, p_since timestamptz)
returns table (
  provider public.ai_provider,
  model text,
  unit text,
  requests bigint,
  failures bigint,
  input_tokens bigint,
  output_tokens bigint,
  cost_usd numeric,
  unpriced_requests bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    e.provider,
    e.model,
    e.unit,
    count(*)::bigint,
    count(*) filter (where not e.succeeded)::bigint,
    coalesce(sum(e.input_tokens), 0)::bigint,
    coalesce(sum(e.output_tokens), 0)::bigint,
    coalesce(sum(e.cost_usd), 0),
    count(*) filter (where e.cost_usd is null and (e.input_tokens > 0 or e.output_tokens > 0))::bigint
  from public.api_usage_events e
  where e.workspace_id = p_workspace_id
    and e.created_at >= p_since
  group by e.provider, e.model, e.unit
  order by 8 desc, 4 desc;
$$;
revoke all on function public.api_usage_summary(uuid, timestamptz) from public, anon;
grant execute on function public.api_usage_summary(uuid, timestamptz) to authenticated;

-- ─── Storage: generated audio ───────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('voice', 'voice', false, 52428800, array['audio/wav', 'audio/mpeg'])
on conflict (id) do nothing;

create policy "voice: members read" on storage.objects for select to authenticated
  using (bucket_id = 'voice' and private.is_workspace_member(private.try_uuid((storage.foldername(name))[1])));

-- Members upload a take only to its own path, and only while it is generating.
create policy "voice: members upload takes" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'voice'
    and exists (
      select 1 from public.voice_generations g
      where name = g.workspace_id || '/' || g.segment_id || '/' || g.id || '.wav'
        and g.status = 'generating'
        and private.has_workspace_role(g.workspace_id, 'member')
    )
  );
