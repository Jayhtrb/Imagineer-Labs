-- Imagineer Labs — Sarvam AI text-to-speech in the Voice Engine.
--
-- * 'sarvam' becomes a valid voice provider for characters, segments and takes.
-- * Takes and usage events keep the provider's request id (support/audit
--   trail). Both are optional: older takes and providers without ids store null.
-- * complete/fail_voice_generation gain an optional p_provider_request_id;
--   everything else about the immutable take lifecycle is unchanged.

create or replace function private.valid_voice_provider(value text)
returns boolean language sql immutable set search_path = '' as $$
  select value in ('elevenlabs', 'openai_speech', 'sarvam', 'mock');
$$;

alter table public.voice_generations
  add column provider_request_id text check (char_length(provider_request_id) <= 200);

alter table public.api_usage_events
  add column provider_request_id text check (char_length(provider_request_id) <= 200);
grant insert (provider_request_id) on public.api_usage_events to authenticated;

-- ─── complete / fail with an optional provider request id ──────────────────
drop function public.complete_voice_generation(uuid, text, text, integer, integer, integer, jsonb, text, jsonb, boolean);
create function public.complete_voice_generation(
  p_generation_id uuid,
  p_storage_path text,
  p_mime_type text,
  p_duration_ms integer,
  p_sample_rate integer,
  p_characters integer,
  p_words jsonb,
  p_timing_source text,
  p_warnings jsonb default '[]',
  p_select boolean default true,
  p_provider_request_id text default null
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
         warnings = coalesce(p_warnings, '[]'), completed_at = now(), error = null, error_code = null,
         provider_request_id = left(p_provider_request_id, 200)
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

drop function public.fail_voice_generation(uuid, text, text);
create function public.fail_voice_generation(
  p_generation_id uuid,
  p_error text,
  p_error_code text default null,
  p_provider_request_id text default null
)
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
     set status = 'failed', error = left(p_error, 1000), error_code = left(p_error_code, 40), completed_at = now(),
         provider_request_id = left(p_provider_request_id, 200)
   where id = p_generation_id and status = 'generating';
  return found;
end;
$$;

revoke all on function
  public.complete_voice_generation(uuid, text, text, integer, integer, integer, jsonb, text, jsonb, boolean, text),
  public.fail_voice_generation(uuid, text, text, text)
from public, anon;
grant execute on function
  public.complete_voice_generation(uuid, text, text, integer, integer, integer, jsonb, text, jsonb, boolean, text),
  public.fail_voice_generation(uuid, text, text, text)
to authenticated;
