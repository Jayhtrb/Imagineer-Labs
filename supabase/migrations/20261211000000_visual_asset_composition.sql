-- Imagineer Labs — Visual Asset Studio ↔ compositions (Phase 5.5 completion)
--
-- Compositions reference library images as `{"kind":"library_image",
-- "libraryAssetId": <uuid>, "sha256": <hex>, …}` inside `spec.assets`. They
-- never hold signed URLs or image bytes. This migration makes the database the
-- guard for those references, whatever path writes the spec (Creative Mode,
-- Code Mode, checkpoint restore, AI Director):
--
-- * BEFORE insert/update of `spec`: every library reference must name a ready,
--   integrity-verified asset in the composition's own workspace whose SHA-256
--   matches the pinned hash, and that is approved (an approved/attached
--   generated candidate, or a member's upload). Otherwise the write fails and
--   nothing changes.
-- * AFTER the write: generated candidates referenced for the first time move
--   approved → attached, recording the composition and revision. `attached` is
--   terminal, so a candidate in use can no longer be rejected or archived and
--   every revision that references it (including checkpoints and queued render
--   jobs) stays renderable. Assets have no delete path for clients, and
--   `visual_assets.asset_id` references them `on delete restrict`.

-- Is this library asset usable in a composition of this workspace? Returns the
-- reason it is not, or null when it is.
create or replace function private.library_image_problem(p_workspace_id uuid, p_ref jsonb)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  asset_id uuid := private.try_uuid(p_ref->>'libraryAssetId');
  a public.assets;
begin
  if asset_id is null then
    return 'has no valid libraryAssetId';
  end if;
  select * into a from public.assets where id = asset_id;
  if a.id is null or a.workspace_id <> p_workspace_id then
    return 'is not in this workspace';
  end if;
  if a.status <> 'ready' or a.verified_at is null then
    return 'is not ready and integrity-verified';
  end if;
  if a.sha256 is distinct from (p_ref->>'sha256') then
    return 'does not match the stored asset''s SHA-256';
  end if;
  if a.origin = 'generated' and not exists (
    select 1 from public.visual_assets v
     where v.asset_id = a.id and v.workspace_id = a.workspace_id and v.status in ('approved', 'attached')
  ) then
    return 'has not been approved';
  end if;
  return null;
end;
$$;

create or replace function private.composition_library_refs_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref record;
  problem text;
begin
  for ref in
    select key, value from jsonb_each(coalesce(new.spec->'assets', '{}'::jsonb))
     where jsonb_typeof(value) = 'object' and value->>'kind' = 'library_image'
  loop
    problem := private.library_image_problem(new.workspace_id, ref.value);
    if problem is not null then
      raise exception 'Library image "%" %', left(ref.key, 64), problem
        using errcode = case when problem = 'is not in this workspace' then '42501' else '22023' end;
    end if;
  end loop;
  return new;
end;
$$;

create trigger video_compositions_library_refs_check
  before insert or update of spec on public.video_compositions
  for each row execute function private.composition_library_refs_check();

create or replace function private.composition_library_refs_attach()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref record;
begin
  for ref in
    select key, private.try_uuid(value->>'libraryAssetId') as asset_id
      from jsonb_each(coalesce(new.spec->'assets', '{}'::jsonb))
     where jsonb_typeof(value) = 'object' and value->>'kind' = 'library_image'
  loop
    perform set_config('imagineer.visual_note',
      left('Inserted into ' || new.name || ' r' || new.revision, 500), true);
    update public.visual_assets
       set status = 'attached', attached_composition_id = new.id, attached_revision = new.revision,
           attached_asset_key = left(ref.key, 64)
     where asset_id = ref.asset_id and workspace_id = new.workspace_id and status = 'approved';
  end loop;
  perform set_config('imagineer.visual_note', '', true);
  return null;
end;
$$;

create trigger video_compositions_library_refs_attach
  after insert or update of spec on public.video_compositions
  for each row execute function private.composition_library_refs_attach();

revoke all on function
  private.library_image_problem(uuid, jsonb),
  private.composition_library_refs_check(),
  private.composition_library_refs_attach()
from public, anon, authenticated;

-- ─── Prompt provenance: keep the AI-proposed prompt next to the edited one ──
alter table public.visual_assets
  add column proposed_prompt text check (char_length(proposed_prompt) <= 4000);

drop function public.propose_visual_assets(uuid, text, text, text, integer, text, text, jsonb, uuid, uuid, text);
create function public.propose_visual_assets(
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
  p_source_scene_id text default null,
  p_proposed_prompt text default null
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
      batch_id, candidate_index, prompt, negative_prompt, aspect_ratio, output_format, quality, params, proposed_prompt)
    values (proj.workspace_id, proj.id, p_source_session_id, p_source_version_id, p_source_scene_id,
      batch, i, p_prompt, nullif(trim(p_negative_prompt), ''), p_aspect_ratio, coalesce(p_output_format, 'png'),
      coalesce(p_quality, 'standard'), coalesce(p_params, '{}'), nullif(left(p_proposed_prompt, 4000), ''))
    returning id into new_id;
    return next new_id;
  end loop;
  perform set_config('imagineer.visual_note', '', true);
end;
$$;

revoke execute on function
  public.propose_visual_assets(uuid, text, text, text, integer, text, text, jsonb, uuid, uuid, text, text)
from public, anon;
grant execute on function
  public.propose_visual_assets(uuid, text, text, text, integer, text, text, jsonb, uuid, uuid, text, text)
to authenticated;
