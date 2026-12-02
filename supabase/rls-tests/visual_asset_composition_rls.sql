-- Visual Asset Studio ↔ compositions: library image references are checked on
-- every spec write (workspace, ready + verified, pinned hash, approval), and
-- referenced candidates are pinned as `attached` so they stay renderable.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('b0000000-0000-0000-0000-00000000000a', 'owner@vac.test',  '{"full_name":"Owner"}'),
  ('b0000000-0000-0000-0000-00000000000b', 'other@vac.test',  '{"full_name":"Other"}'),
  ('b0000000-0000-0000-0000-00000000000d', 'viewer@vac.test', '{"full_name":"Viewer"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = 'b0000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = 'b0000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;
insert into public.workspace_members (workspace_id, user_id, role)
  select ws, 'b0000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from ctx;

insert into public.projects (id, workspace_id, name) values
  ('b1000000-0000-0000-0000-000000000001', (select ws from ctx), 'Film'),
  ('b1000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'Theirs');
insert into public.video_compositions (id, workspace_id, project_id, name, spec, width, height, fps, duration_in_frames) values
  ('b5000000-0000-0000-0000-000000000001', (select ws from ctx), 'b1000000-0000-0000-0000-000000000001', 'Cut', '{}', 1280, 720, 30, 60);

-- Verified library assets (the integrity pipeline itself is covered by asset_integrity_rls).
insert into public.assets (id, workspace_id, project_id, origin, status, name, storage_path, mime_type, byte_size,
  width, height, sha256, md5, verified_at, integrity_key_id) values
  -- generated, approved candidate
  ('b6000000-0000-0000-0000-000000000001', (select ws from ctx), 'b1000000-0000-0000-0000-000000000001', 'generated', 'ready',
   'Harbour', (select ws from ctx) || '/generated/1.png', 'image/png', 100, 1536, 864, repeat('1', 64), repeat('a', 32), now(), 'test'),
  -- generated, still in review
  ('b6000000-0000-0000-0000-000000000002', (select ws from ctx), 'b1000000-0000-0000-0000-000000000001', 'generated', 'ready',
   'Review', (select ws from ctx) || '/generated/2.png', 'image/png', 100, 1536, 864, repeat('2', 64), repeat('a', 32), now(), 'test'),
  -- upload (approved by the uploading member)
  ('b6000000-0000-0000-0000-000000000003', (select ws from ctx), null, 'upload', 'ready',
   'Logo', (select ws from ctx) || '/uploads/3.png', 'image/png', 100, 512, 512, repeat('3', 64), repeat('a', 32), now(), 'test'),
  -- pending (never verified)
  ('b6000000-0000-0000-0000-000000000004', (select ws from ctx), null, 'upload', 'pending',
   'Pending', (select ws from ctx) || '/uploads/4.png', 'image/png', 100, 512, 512, repeat('4', 64), null, null, null),
  -- another workspace's approved upload
  ('b6000000-0000-0000-0000-000000000005', (select other_ws from ctx), null, 'upload', 'ready',
   'Theirs', (select other_ws from ctx) || '/uploads/5.png', 'image/png', 100, 512, 512, repeat('5', 64), repeat('a', 32), now(), 'test');
insert into public.visual_assets (id, workspace_id, project_id, batch_id, candidate_index, prompt, aspect_ratio, status,
  provider, model, asset_id) values
  ('b7000000-0000-0000-0000-000000000001', (select ws from ctx), 'b1000000-0000-0000-0000-000000000001',
   'b8000000-0000-0000-0000-000000000001', 0, 'A misty harbour', '16:9', 'approved', 'mock', 'mock-image-1', 'b6000000-0000-0000-0000-000000000001'),
  ('b7000000-0000-0000-0000-000000000002', (select ws from ctx), 'b1000000-0000-0000-0000-000000000001',
   'b8000000-0000-0000-0000-000000000001', 1, 'A misty harbour', '16:9', 'generated', 'mock', 'mock-image-1', 'b6000000-0000-0000-0000-000000000002');

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;
-- A minimal valid spec whose first scene shows library asset `asset` (key "hero").
create function pg_temp.spec(asset uuid, sha text) returns jsonb language sql as $$
  select jsonb_build_object(
    'schemaVersion', 1, 'name', 'Cut', 'width', 1280, 'height', 720, 'fps', 30,
    'assets', jsonb_build_object('hero', jsonb_build_object(
      'kind', 'library_image', 'libraryAssetId', asset, 'sha256', sha, 'width', 1536, 'height', 864)),
    'scenes', jsonb_build_array(jsonb_build_object('id', 'intro', 'durationInFrames', 60,
      'layers', jsonb_build_array(jsonb_build_object('id', 'studio-image', 'type', 'image', 'assetId', 'hero',
        'width', 1280, 'height', 720)))));
$$;
create function pg_temp.save(spec jsonb) returns integer language sql as $$
  select public.save_composition('b5000000-0000-0000-0000-000000000001',
    (select revision from public.video_compositions where id = 'b5000000-0000-0000-0000-000000000001'),
    'Cut', spec, 1280, 720, 30::smallint, 60, 'visual_assets', 'test');
$$;

set role authenticated;
select pg_temp.act_as('b0000000-0000-0000-0000-00000000000a');

do $$
declare
  r1 integer;
  r2 integer;
begin
  -- Rejections: nothing is written.
  begin
    perform pg_temp.save(pg_temp.spec('b6000000-0000-0000-0000-000000000005', repeat('5', 64)));
    raise exception 'expected another workspace''s asset to be rejected';
  exception when insufficient_privilege then null;
  end;
  begin
    perform pg_temp.save(pg_temp.spec('b6000000-0000-0000-0000-000000000002', repeat('2', 64)));
    raise exception 'expected an unapproved candidate to be rejected';
  exception when invalid_parameter_value then
    assert sqlerrm like 'Library image "hero" has not been approved', sqlerrm;
  end;
  begin
    perform pg_temp.save(pg_temp.spec('b6000000-0000-0000-0000-000000000004', repeat('4', 64)));
    raise exception 'expected a pending asset to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform pg_temp.save(pg_temp.spec('b6000000-0000-0000-0000-000000000001', repeat('9', 64)));
    raise exception 'expected a hash mismatch to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform pg_temp.save(pg_temp.spec('b6000000-0000-0000-0000-0000000000ff', repeat('1', 64)));
    raise exception 'expected an unknown asset to be rejected';
  exception when insufficient_privilege then null;
  end;
  assert (select revision from public.video_compositions where id = 'b5000000-0000-0000-0000-000000000001') = 1,
    'rejected writes changed nothing';
  assert (select status from public.visual_assets where id = 'b7000000-0000-0000-0000-000000000001') = 'approved',
    'rejected writes attached nothing';

  -- Approved candidate: saved, and pinned as attached to this revision.
  r1 := pg_temp.save(pg_temp.spec('b6000000-0000-0000-0000-000000000001', repeat('1', 64)));
  assert r1 = 2, 'new revision';
  assert (select status from public.visual_assets where id = 'b7000000-0000-0000-0000-000000000001') = 'attached', 'pinned';
  assert (select attached_composition_id = 'b5000000-0000-0000-0000-000000000001' and attached_revision = 2
            from public.visual_assets where id = 'b7000000-0000-0000-0000-000000000001'), 'attachment recorded';
  assert exists (select 1 from public.visual_asset_events where visual_asset_id = 'b7000000-0000-0000-0000-000000000001'
                   and to_status = 'attached' and note like 'Inserted into Cut r2'), 'audited';

  -- A candidate in use can no longer be rejected or archived.
  begin
    perform public.review_visual_asset('b7000000-0000-0000-0000-000000000001', 'reject');
    raise exception 'expected an attached candidate to be unrejectable';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.archive_visual_asset('b7000000-0000-0000-0000-000000000001');
    raise exception 'expected an attached candidate to be unarchivable';
  exception when invalid_parameter_value then null;
  end;

  -- Replace with an upload (new revision; the old one is a checkpoint) and restore it.
  r2 := pg_temp.save(pg_temp.spec('b6000000-0000-0000-0000-000000000003', repeat('3', 64)));
  assert r2 = 3, 'replacement is a new revision';
  assert (select spec->'assets'->'hero'->>'libraryAssetId' from public.composition_checkpoints
           where composition_id = 'b5000000-0000-0000-0000-000000000001' and revision = 2)
         = 'b6000000-0000-0000-0000-000000000001', 'previous revision preserved';
  perform public.restore_composition_checkpoint(
    (select id from public.composition_checkpoints where composition_id = 'b5000000-0000-0000-0000-000000000001' and revision = 2), 3);
  assert (select spec->'assets'->'hero'->>'libraryAssetId' from public.video_compositions
           where id = 'b5000000-0000-0000-0000-000000000001') = 'b6000000-0000-0000-0000-000000000001', 'restored';

  -- Compositions without library images are unaffected.
  perform pg_temp.save('{"schemaVersion":1,"name":"Cut","width":1280,"height":720,"fps":30,"scenes":[{"id":"intro","durationInFrames":60}]}');
end $$;

-- Viewers can't write at all; the other workspace sees nothing.
select pg_temp.act_as('b0000000-0000-0000-0000-00000000000d');
do $$
begin
  begin
    perform pg_temp.save(pg_temp.spec('b6000000-0000-0000-0000-000000000003', repeat('3', 64)));
    raise exception 'expected viewer write to fail';
  exception when insufficient_privilege then null;
  end;
end $$;
select pg_temp.act_as('b0000000-0000-0000-0000-00000000000b');
do $$
begin
  assert (select count(*) from public.visual_assets) = 0, 'candidates isolated';
  assert (select count(*) from public.assets where workspace_id <> (select other_ws from ctx)) = 0, 'library isolated';
end $$;
reset role;

-- The checks are internal: clients can't call them directly.
do $$
begin
  assert not has_function_privilege('authenticated', 'private.library_image_problem(uuid, jsonb)', 'execute'),
    'helper is private';
end $$;
\echo 'visual asset composition RLS tests passed'
