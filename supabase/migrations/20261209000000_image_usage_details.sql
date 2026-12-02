-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Image provider usage details (Phase 5.5, Increment 2.1)
--
-- Live OpenAI/Gemini adapters report token usage (OpenAI: input/output and
-- text/image token splits; Gemini: prompt/candidates/image tokens) and the
-- number of provider requests (Gemini makes one per image). The API Hub
-- ledger keeps its convention for images — one unpriced `images` event per
-- attempt with the image count — and these provider-reported numbers are kept
-- on the attempt for audit. Nothing here computes a price.
--
-- `images_billed` keeps its name but means "images returned by the provider";
-- providers may bill differently (e.g. by tokens).
-- ════════════════════════════════════════════════════════════════════════════

alter table public.visual_generation_attempts
  add column usage_details jsonb not null default '{}'
    check (jsonb_typeof(usage_details) = 'object' and pg_column_size(usage_details) <= 4096);

comment on column public.visual_generation_attempts.images_billed is
  'Images returned by the provider for this attempt (providers may bill differently, e.g. by tokens).';

drop function public.finish_visual_attempt(uuid, integer, bigint, text, text);

create or replace function public.finish_visual_attempt(
  p_attempt_id uuid,
  p_images_billed integer default 0,
  p_usage_event_id bigint default null,
  p_error_code text default null,
  p_error text default null,
  p_usage_details jsonb default null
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

  -- Provider-reported usage: a flat object of non-negative numbers, small.
  if p_usage_details is not null and (
    jsonb_typeof(p_usage_details) <> 'object'
    or pg_column_size(p_usage_details) > 4096
    or exists (
      select 1 from jsonb_each(p_usage_details) d
       where jsonb_typeof(d.value) <> 'number' or (d.value)::text::numeric < 0
    )
  ) then
    raise exception 'Usage details must be an object of non-negative numbers' using errcode = '22023';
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
         usage_event_id = p_usage_event_id, usage_details = coalesce(p_usage_details, '{}'),
         error_code = left(p_error_code, 40), error = left(p_error, 1000), completed_at = now()
   where id = p_attempt_id;
  return outcome;
end;
$$;

revoke execute on function public.finish_visual_attempt(uuid, integer, bigint, text, text, jsonb) from public, anon;
grant execute on function public.finish_visual_attempt(uuid, integer, bigint, text, text, jsonb) to authenticated;
