-- Visual Asset Studio: lifecycle, audit, storage paths, approvals, uploads, isolation.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-0000-0000-00000000000a', 'owner@visual.test',  '{"full_name":"Owner"}'),
  ('a0000000-0000-0000-0000-00000000000b', 'other@visual.test',  '{"full_name":"Other"}'),
  ('a0000000-0000-0000-0000-00000000000c', 'member@visual.test', '{"full_name":"Member"}'),
  ('a0000000-0000-0000-0000-00000000000d', 'viewer@visual.test', '{"full_name":"Viewer"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = 'a0000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = 'a0000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, 'a0000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from ctx
  union all
  select ws, 'a0000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from ctx;

insert into public.projects (id, workspace_id, name) values
  ('a1000000-0000-0000-0000-000000000001', (select ws from ctx), 'Launch'),
  ('a1000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'Theirs'),
  ('a1000000-0000-0000-0000-000000000003', (select ws from ctx), 'Other project');
insert into public.director_sessions (id, workspace_id, project_id, title) values
  ('a2000000-0000-0000-0000-000000000001', (select ws from ctx), 'a1000000-0000-0000-0000-000000000001', 'Storyboard'),
  ('a2000000-0000-0000-0000-000000000003', (select ws from ctx), 'a1000000-0000-0000-0000-000000000003', 'Other storyboard');
insert into public.director_versions (id, workspace_id, session_id, version_number, kind, summary, document) values
  ('a3000000-0000-0000-0000-000000000001', (select ws from ctx), 'a2000000-0000-0000-0000-000000000001', 1, 'storyboard', 'Storyboard', '{}');
insert into public.api_credentials (id, workspace_id, provider, label, key_hint) values
  ('a4000000-0000-0000-0000-000000000001', (select ws from ctx), 'openai', 'OpenAI', 'sk-…abcd'),
  ('a4000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'openai', 'Theirs', 'sk-…wxyz');
insert into public.video_compositions (id, workspace_id, project_id, name, spec, width, height, fps, duration_in_frames) values
  ('a5000000-0000-0000-0000-000000000001', (select ws from ctx), 'a1000000-0000-0000-0000-000000000001', 'Film', '{}', 1920, 1080, 30, 300),
  ('a5000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'a1000000-0000-0000-0000-000000000002', 'Theirs', '{}', 1920, 1080, 30, 300);

-- A usage event in the other workspace (its id leaks; it must still be refused).
create temporary table foreign_usage as
  with e as (
    insert into public.api_usage_events (workspace_id, provider, model, operation, succeeded, output_tokens, unit)
    values ((select other_ws from ctx), 'openai', 'gpt-image-1', 'images.generate', true, 1, 'images')
    returning id
  ) select e.id as usage_id from e;
grant select on foreign_usage to authenticated;

-- Integrity: a test key, and a helper that plays the trusted server (it
-- re-implements the attestation payload independently of the migration).
insert into private.asset_integrity_keys (key_id, secret)
values ('test', decode('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', 'base64'));
grant usage on schema extensions to authenticated;
create function pg_temp.attest(kind text, subject uuid, attempt uuid, ws uuid, path text, mime text,
  size bigint, w integer, h integer, sha text, md5 text) returns text language sql as $$
  select 'test.' || encode(extensions.hmac(convert_to(concat_ws(E'\n', 'imagineer-asset-integrity-v1', kind,
    subject::text, coalesce(attempt::text, '-'), ws::text, path, mime, size::text, w::text, h::text, sha, md5), 'UTF8'),
    decode('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', 'base64'), 'sha256'), 'hex');
$$;
create function pg_temp.meta(size bigint, mime text, md5 text) returns jsonb language sql as $$
  select jsonb_build_object('size', size, 'contentLength', size, 'mimetype', mime, 'eTag', '"' || md5 || '"');
$$;

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;
create temporary table ids (name text primary key, id uuid);
grant all on ids to authenticated;

-- The lifecycle is enforced even for privileged writers.
do $$
declare v uuid;
begin
  insert into public.visual_assets (workspace_id, project_id, batch_id, candidate_index, prompt, aspect_ratio)
  values ((select ws from ctx), 'a1000000-0000-0000-0000-000000000001', gen_random_uuid(), 0, 'x', '1:1') returning id into v;
  begin
    update public.visual_assets set status = 'generating' where id = v;
    update public.visual_assets set status = 'approved' where id = v;
    raise exception 'expected generating → approved to be rejected';
  exception when invalid_parameter_value then null;
  end;
  delete from public.visual_assets where id = v;
end $$;

set role authenticated;
select pg_temp.act_as('a0000000-0000-0000-0000-00000000000c');

-- ── Member: propose, generate, store, review, attach ───────────────────────
do $$
declare
  ws uuid := (select ws from ctx);
  c uuid[];
  attempt uuid;
  attempt2 uuid;
  asset uuid;
  outcome text;
  new_usage bigint;
begin
  select array_agg(x order by x) into c from (
    select public.propose_visual_assets(
      'a1000000-0000-0000-0000-000000000001', 'Calm abstract gradient, no text', 'text, logos', '16:9', 3,
      'png', 'standard', '{"style":"soft"}', 'a2000000-0000-0000-0000-000000000001',
      'a3000000-0000-0000-0000-000000000001', 's2') as x
  ) t;
  -- Keep the batch order (candidate_index), not uuid order.
  select array_agg(id order by candidate_index) into c from public.visual_assets where id = any (c);
  insert into ids values ('c1', c[1]), ('c2', c[2]), ('c3', c[3]);
  assert array_length(c, 1) = 3, 'three candidates proposed';
  assert (select count(*) from public.visual_assets where status = 'proposed' and source_scene_id = 's2') = 3, 'proposed with source scene';
  assert (select count(*) from public.visual_asset_events where to_status = 'proposed' and note = 'Proposed') = 3, 'proposals audited';

  -- Source storyboards must belong to the same project.
  begin
    perform public.propose_visual_assets('a1000000-0000-0000-0000-000000000001', 'x', null, '1:1', 1, 'png', 'standard', '{}', 'a2000000-0000-0000-0000-000000000003');
    raise exception 'expected foreign storyboard to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.propose_visual_assets('a1000000-0000-0000-0000-000000000001', 'x', null, '1:1', 9);
    raise exception 'expected candidate limit';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.propose_visual_assets('a1000000-0000-0000-0000-000000000001', 'x', null, 'banana', 1);
    raise exception 'expected aspect check';
  exception when check_violation then null;
  end;
  begin
    perform public.propose_visual_assets('a1000000-0000-0000-0000-000000000002', 'x', null, '1:1', 1);
    raise exception 'expected cross-tenant propose to be denied';
  exception when insufficient_privilege then null;
  end;

  -- No direct writes: everything goes through the lifecycle RPCs.
  begin
    update public.visual_assets set status = 'approved' where id = c[1];
    raise exception 'expected direct update to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.visual_assets (workspace_id, project_id, batch_id, candidate_index, prompt, aspect_ratio)
    values (ws, 'a1000000-0000-0000-0000-000000000001', gen_random_uuid(), 0, 'x', '1:1');
    raise exception 'expected direct insert to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.review_visual_asset(c[1], 'approve');
    raise exception 'expected approval without an image to fail';
  exception when invalid_parameter_value then null;
  end;

  -- Credentials must be this workspace's and match the provider.
  begin
    perform public.start_visual_generation(array[c[1]], 'openai', 'gpt-image-1', '{}', 'openai', 'a4000000-0000-0000-0000-000000000002');
    raise exception 'expected foreign credential to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.start_visual_generation(array[c[1]], 'gemini', 'imagen-3', '{}', 'openai', 'a4000000-0000-0000-0000-000000000001');
    raise exception 'expected provider mismatch to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.start_visual_generation(array[c[1]], 'openai', 'gpt-image-1', '{}');
    raise exception 'expected missing credential to be rejected';
  exception when invalid_parameter_value then null;
  end;

  attempt := public.start_visual_generation(array[c[1], c[2]], 'mock', 'mock-image-1',
    '{"prompt":"Calm abstract gradient, no text","candidates":2,"size":{"width":512,"height":288}}');
  insert into ids values ('attempt1', attempt);
  assert (select count(*) from public.visual_assets where current_attempt_id = attempt and status = 'generating') = 2, 'generating';
  begin
    perform public.start_visual_generation(array[c[1]], 'mock', 'mock-image-1', '{}');
    raise exception 'expected double start to fail';
  exception when invalid_parameter_value then null;
  end;

  -- Storage: only the candidate's own path, only while generating.
  insert into storage.objects (bucket_id, name, metadata)
  values ('assets', ws || '/generated/' || c[1] || '.png', pg_temp.meta(2048, 'image/png', repeat('e', 32)));
  begin
    insert into storage.objects (bucket_id, name) values ('assets', ws || '/generated/anything.png');
    raise exception 'expected arbitrary path to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('assets', ws || '/generated/' || c[3] || '.png');
    raise exception 'expected upload for a proposed candidate to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('assets', (select other_ws from ctx) || '/generated/' || c[1] || '.png');
    raise exception 'expected cross-workspace path to be denied';
  exception when insufficient_privilege then null;
  end;

  begin
    perform public.complete_visual_candidate(c[1], gen_random_uuid(), 'image/png', 2048, 512, 288, repeat('a', 64), repeat('e', 32), 'test.' || repeat('0', 64));
    raise exception 'expected wrong attempt to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.complete_visual_candidate(c[2], attempt, 'image/png', 2048, 512, 288, repeat('b', 64), repeat('e', 32),
      pg_temp.attest('generated', c[2], attempt, ws, ws || '/generated/' || c[2] || '.png', 'image/png', 2048, 512, 288, repeat('b', 64), repeat('e', 32)));
    raise exception 'expected missing file to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.complete_visual_candidate(c[1], attempt, 'image/svg+xml', 2048, 512, 288, repeat('a', 64), repeat('e', 32), 'test.' || repeat('0', 64));
    raise exception 'expected SVG to be rejected';
  exception when invalid_parameter_value then null;
  end;
  asset := public.complete_visual_candidate(c[1], attempt, 'image/png', 2048, 512, 288, repeat('a', 64), repeat('e', 32),
    pg_temp.attest('generated', c[1], attempt, ws, ws || '/generated/' || c[1] || '.png', 'image/png', 2048, 512, 288, repeat('a', 64), repeat('e', 32)),
    '{"requestId":"mock-1","revisedPrompt":null}');
  assert (select verified_at is not null and integrity_key_id = 'test' and md5 = repeat('e', 32) from public.assets where id = asset), 'verified asset';
  assert (select status from public.visual_assets where id = c[1]) = 'generated', 'candidate generated';
  assert (select origin::text || '/' || status::text from public.assets where id = asset) = 'generated/ready', 'library asset created';
  assert (select storage_path from public.assets where id = asset) = ws || '/generated/' || c[1] || '.png', 'stored at its own path';

  -- Usage ledger accepts image counts; finishing links it and fails the rest.
  begin
    perform public.finish_visual_attempt(attempt, 1, (select f.usage_id as fid from foreign_usage f));
    raise exception 'expected a foreign usage event to be refused';
  exception when insufficient_privilege then null;
  end;
  assert (select status from public.visual_generation_attempts where id = attempt) = 'running', 'refused finish changed nothing';
  insert into public.api_usage_events (workspace_id, credential_id, provider, model, operation, succeeded, output_tokens, unit)
  values (ws, null, 'openai', 'mock-image-1', 'images.generate', true, 1, 'images')
  returning id into new_usage;
  assert (select cost_usd from public.api_usage_events where id = new_usage) is null, 'image usage unpriced';
  begin
    perform public.finish_visual_attempt(attempt, 1, new_usage, null, null, '{"output_tokens": "lots"}');
    raise exception 'expected non-numeric usage details to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.finish_visual_attempt(attempt, 1, new_usage, null, null, '{"output_tokens": -5}');
    raise exception 'expected negative usage details to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.finish_visual_attempt(attempt, 1, new_usage, null, null, '[1, 2]');
    raise exception 'expected non-object usage details to be rejected';
  exception when invalid_parameter_value then null;
  end;
  assert (select status from public.visual_generation_attempts where id = attempt) = 'running', 'refused finishes changed nothing';
  outcome := public.finish_visual_attempt(attempt, 1, new_usage, null, null,
    '{"input_tokens": 40, "output_tokens": 2000, "output_image_tokens": 2000, "requests": 1}');
  assert (select usage_details->>'output_image_tokens' from public.visual_generation_attempts where id = attempt) = '2000',
    'provider usage details recorded on the attempt';
  assert outcome = 'partial', 'one of two returned';
  assert (select status::text || '/' || error_code from public.visual_assets where id = c[2]) = 'failed/not_returned', 'missing candidate failed';
  assert (select candidates_returned from public.visual_generation_attempts where id = attempt) = 1, 'returned count';
  assert (select usage_event_id from public.visual_generation_attempts where id = attempt) = new_usage, 'usage linked';
  assert public.finish_visual_attempt(attempt) = 'partial', 'finishing twice is a no-op';

  -- Retry the failed candidate; a provider failure is recorded.
  attempt2 := public.start_visual_generation(array[c[2]], 'mock', 'mock-image-1', '{}');
  outcome := public.finish_visual_attempt(attempt2, 0, null, 'content_policy', 'The provider declined this prompt.');
  assert outcome = 'failed', 'attempt failed';
  assert (select error_code from public.visual_assets where id = c[2]) = 'content_policy', 'error recorded';
  assert (select error_code from public.visual_generation_attempts where id = attempt2) = 'content_policy', 'attempt error recorded';

  -- Generated prompts are immutable.
  begin
    perform public.update_visual_prompt((select batch_id from public.visual_assets where id = c[1]), 'changed', null);
    raise exception 'expected prompt edit after generation to be rejected';
  exception when invalid_parameter_value then null;
  end;

  -- Review: approve, revoke, reconsider.
  assert public.review_visual_asset(c[1], 'approve', 'Looks great') = 'approved', 'approved';
  assert (select reviewed_by from public.visual_assets where id = c[1]) = 'a0000000-0000-0000-0000-00000000000c', 'reviewer recorded';
  assert public.review_visual_asset(c[1], 'reject', 'Too busy behind the headline') = 'rejected', 'rejected';
  assert public.review_visual_asset(c[1], 'approve') = 'approved', 'reconsidered';
  begin
    perform public.review_visual_asset(c[2], 'approve');
    raise exception 'expected failed candidate approval to fail';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.review_visual_asset(c[1], 'maybe');
    raise exception 'expected invalid decision';
  exception when invalid_parameter_value then null;
  end;

  -- Attachment records an explicit insertion; it never edits the composition.
  begin
    perform public.record_visual_asset_attachment(c[1], 'a5000000-0000-0000-0000-000000000001', 99, 'bg');
    raise exception 'expected unknown revision to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.record_visual_asset_attachment(c[1], 'a5000000-0000-0000-0000-000000000002', 1, 'bg');
    raise exception 'expected foreign composition to be denied';
  exception when insufficient_privilege then null;
  end;
  perform public.record_visual_asset_attachment(c[1], 'a5000000-0000-0000-0000-000000000001', 1, 'scene_bg');
  assert (select status from public.visual_assets where id = c[1]) = 'attached', 'attached';
  assert (select spec from public.video_compositions where id = 'a5000000-0000-0000-0000-000000000001') = '{}', 'composition untouched';
  begin
    perform public.archive_visual_asset(c[1]);
    raise exception 'expected attached asset archive to be rejected';
  exception when invalid_parameter_value then null;
  end;

  perform public.archive_visual_asset(c[3], 'Not needed');
  begin
    perform public.start_visual_generation(array[c[3]], 'mock', 'mock-image-1', '{}');
    raise exception 'expected archived candidate generation to fail';
  exception when invalid_parameter_value then null;
  end;

  -- The audit trail is complete, ordered and attributed.
  assert (select string_agg(to_status::text, ',' order by id) from public.visual_asset_events where visual_asset_id = c[1])
    = 'proposed,generating,generated,approved,rejected,approved,attached', 'full history for c1';
  assert (select count(*) from public.visual_asset_events where visual_asset_id = c[1] and actor = 'a0000000-0000-0000-0000-00000000000c') = 7, 'actor recorded';
  assert (select note from public.visual_asset_events where visual_asset_id = c[1] and to_status = 'rejected') = 'Too busy behind the headline', 'review note kept';
  assert (select attempt_id from public.visual_asset_events where visual_asset_id = c[1] and to_status = 'generated') = attempt, 'attempt recorded';
  begin
    update public.visual_asset_events set note = 'tampered';
    raise exception 'expected audit update to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.visual_asset_events;
    raise exception 'expected audit delete to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Member: uploads into the asset library ─────────────────────────────────
do $$
declare
  ws uuid := (select ws from ctx);
  up record;
  bad record;
begin
  select * into up from public.create_asset_upload(ws, 'a1000000-0000-0000-0000-000000000001', 'hero.png', 'image/png', 1000, 640, 360, repeat('c', 64), repeat('1', 32));
  assert up.storage_path = ws || '/uploads/' || up.id || '.png', 'upload path assigned';
  begin
    perform public.complete_asset_upload(up.id, pg_temp.attest('upload', up.id, null, ws, up.storage_path, 'image/png', 1000, 640, 360, repeat('c', 64), repeat('1', 32)));
    raise exception 'expected completion before upload to fail';
  exception when invalid_parameter_value then null;
  end;
  insert into storage.objects (bucket_id, name, metadata) values ('assets', up.storage_path, pg_temp.meta(1000, 'image/png', repeat('1', 32)));
  assert public.complete_asset_upload(up.id, pg_temp.attest('upload', up.id, null, ws, up.storage_path, 'image/png', 1000, 640, 360, repeat('c', 64), repeat('1', 32))), 'upload completed';
  assert (select status from public.assets where id = up.id) = 'ready', 'asset ready';
  begin
    insert into storage.objects (bucket_id, name) values ('assets', up.storage_path);
    raise exception 'expected overwrite of a ready asset to be denied';
  exception when insufficient_privilege then null;
  end;

  select * into bad from public.create_asset_upload(ws, null, 'lie.png', 'image/png', 5000, 640, 360, repeat('d', 64), repeat('2', 32));
  insert into storage.objects (bucket_id, name, metadata) values ('assets', bad.storage_path, pg_temp.meta(99, 'image/png', repeat('2', 32)));
  begin
    perform public.complete_asset_upload(bad.id, pg_temp.attest('upload', bad.id, null, ws, bad.storage_path, 'image/png', 5000, 640, 360, repeat('d', 64), repeat('2', 32)));
    raise exception 'expected size mismatch to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.create_asset_upload(ws, null, 'x.svg', 'image/svg+xml', 10, 64, 64, repeat('e', 64), repeat('3', 32));
    raise exception 'expected SVG upload to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.create_asset_upload(ws, null, 'huge.png', 'image/png', 30000000, 640, 360, repeat('f', 64), repeat('3', 32));
    raise exception 'expected oversize upload to be rejected';
  exception when check_violation then null;
  end;
  begin
    perform public.create_asset_upload(ws, null, 'tiny.png', 'image/png', 100, 8, 8, repeat('f', 64), repeat('3', 32));
    raise exception 'expected tiny image to be rejected';
  exception when check_violation then null;
  end;
  begin
    perform public.create_asset_upload(ws, 'a1000000-0000-0000-0000-000000000002', 'x.png', 'image/png', 100, 64, 64, repeat('f', 64), repeat('3', 32));
    raise exception 'expected cross-tenant project to be rejected';
  exception when foreign_key_violation then null;
  end;
  begin
    perform public.create_asset_upload((select other_ws from ctx), null, 'x.png', 'image/png', 100, 64, 64, repeat('f', 64), repeat('3', 32));
    raise exception 'expected cross-tenant upload to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.assets (workspace_id, origin, name, storage_path, mime_type, byte_size, width, height, sha256)
    values (ws, 'upload', 'x', ws || '/x.png', 'image/png', 1, 64, 64, repeat('f', 64));
    raise exception 'expected direct asset insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Member: concurrency limit ──────────────────────────────────────────────
do $$
declare
  i integer;
  v uuid;
begin
  for i in 1..4 loop
    v := public.propose_visual_assets('a1000000-0000-0000-0000-000000000001', 'batch ' || i, null, '1:1', 1);
    perform public.start_visual_generation(array[v], 'mock', 'mock-image-1', '{}');
  end loop;
  v := public.propose_visual_assets('a1000000-0000-0000-0000-000000000001', 'one too many', null, '1:1', 1);
  begin
    perform public.start_visual_generation(array[v], 'mock', 'mock-image-1', '{}');
    raise exception 'expected concurrency limit';
  exception when program_limit_exceeded then null;
  end;
end $$;

-- ── Viewer: read-only ───────────────────────────────────────────────────────
select pg_temp.act_as('a0000000-0000-0000-0000-00000000000d');
do $$
declare ws uuid := (select ws from ctx);
begin
  assert (select count(*) from public.visual_assets) >= 3, 'viewer reads candidates';
  assert (select count(*) from public.visual_asset_events) > 0, 'viewer reads history';
  assert (select count(*) from storage.objects where bucket_id = 'assets') >= 1, 'viewer reads files';
  begin
    perform public.propose_visual_assets('a1000000-0000-0000-0000-000000000001', 'x', null, '1:1', 1);
    raise exception 'expected viewer propose to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.review_visual_asset((select id from ids where name = 'c2'), 'reject');
    raise exception 'expected viewer review to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.archive_visual_asset((select id from ids where name = 'c2'));
    raise exception 'expected viewer archive to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.create_asset_upload(ws, null, 'x.png', 'image/png', 100, 64, 64, repeat('f', 64), repeat('3', 32));
    raise exception 'expected viewer upload to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Other tenant: nothing visible, nothing writable ────────────────────────
select pg_temp.act_as('a0000000-0000-0000-0000-00000000000b');
do $$
declare ws uuid := (select ws from ctx);
begin
  assert (select count(*) from public.visual_assets) = 0, 'no foreign candidates';
  assert (select count(*) from public.visual_asset_events) = 0, 'no foreign history';
  assert (select count(*) from public.visual_generation_attempts) = 0, 'no foreign attempts';
  assert (select count(*) from public.assets) = 0, 'no foreign assets';
  assert (select count(*) from storage.objects where bucket_id = 'assets') = 0, 'no foreign files';
  begin
    perform public.review_visual_asset((select id from ids where name = 'c2'), 'reject');
    raise exception 'expected cross-tenant review to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.start_visual_generation(array[(select id from ids where name = 'c2')], 'mock', 'mock-image-1', '{}');
    raise exception 'expected cross-tenant generation to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.finish_visual_attempt((select id from ids where name = 'attempt1'));
    raise exception 'expected cross-tenant finish to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('assets', ws || '/generated/' || (select id from ids where name = 'c2') || '.png');
    raise exception 'expected cross-tenant file write to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Deleting a project keeps the library, removes its candidates ───────────
reset role;
do $$
declare before_assets integer := (select count(*) from public.assets);
begin
  delete from public.projects where id = 'a1000000-0000-0000-0000-000000000001';
  assert (select count(*) from public.visual_assets) = 0, 'candidates removed with the project';
  assert (select count(*) from public.assets) = before_assets, 'library assets kept';
  assert (select count(*) from public.assets where project_id is not null) = 0, 'project link cleared';
end $$;

\echo 'visual assets RLS tests passed'
