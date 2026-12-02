-- Video Analyzer isolation, permissions and storage scoping.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('31000000-0000-0000-0000-00000000000a', 'owner@analyzer.test',  '{"full_name":"Owner"}'),
  ('31000000-0000-0000-0000-00000000000b', 'other@analyzer.test',  '{"full_name":"Other"}'),
  ('31000000-0000-0000-0000-00000000000c', 'member@analyzer.test', '{"full_name":"Member"}'),
  ('31000000-0000-0000-0000-00000000000d', 'viewer@analyzer.test', '{"full_name":"Viewer"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = '31000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = '31000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, '31000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from ctx
  union all
  select ws, '31000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from ctx;

insert into public.projects (id, workspace_id, name) values
  ('41000000-0000-0000-0000-000000000001', (select ws from ctx), 'Launch'),
  ('41000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'Other project');

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;

-- ── Member creates, reads and edits own-workspace reference videos ───────────
set role authenticated;
select pg_temp.act_as('31000000-0000-0000-0000-00000000000c');

do $$
declare ws uuid := (select ws from ctx);
begin
  insert into public.reference_videos (id, workspace_id, project_id, name, storage_path, mime_type, size_bytes)
  values ('51000000-0000-0000-0000-000000000001', ws, '41000000-0000-0000-0000-000000000001', 'Teaser',
          ws || '/51000000-0000-0000-0000-000000000001.mp4', 'video/mp4', 1234);
  assert (select created_by from public.reference_videos where id = '51000000-0000-0000-0000-000000000001')
         = '31000000-0000-0000-0000-00000000000c', 'creator recorded';

  update public.reference_videos set name = 'Teaser v2';
  assert (select name from public.reference_videos where id = '51000000-0000-0000-0000-000000000001') = 'Teaser v2', 'member edits';

  -- Ownership columns cannot be changed.
  begin
    update public.reference_videos set workspace_id = (select other_ws from ctx);
    raise exception 'expected workspace_id update to be denied';
  exception when insufficient_privilege then null;
  end;

  -- Cannot attach a reference to another workspace's project.
  begin
    insert into public.reference_videos (workspace_id, project_id, name, storage_path, mime_type, size_bytes)
    values (ws, '41000000-0000-0000-0000-000000000002', 'Cross', ws || '/cross.mp4', 'video/mp4', 1);
    raise exception 'expected cross-workspace project to be rejected';
  exception when foreign_key_violation then null;
  end;

  -- Database guards mirror the schema limits.
  begin
    insert into public.reference_videos (workspace_id, name, storage_path, mime_type, size_bytes)
    values (ws, repeat('x', 161), ws || '/long.mp4', 'video/mp4', 1);
    raise exception 'expected over-long name to be rejected';
  exception when check_violation then null;
  end;
end $$;

-- ── Viewer: read-only ───────────────────────────────────────────────────────
select pg_temp.act_as('31000000-0000-0000-0000-00000000000d');
do $$
begin
  assert (select count(*) from public.reference_videos) = 1, 'viewer reads references';
  update public.reference_videos set name = 'Viewer edit';
  assert (select name from public.reference_videos where id = '51000000-0000-0000-0000-000000000001') = 'Teaser v2', 'viewer cannot edit';
  delete from public.reference_videos;
  assert (select count(*) from public.reference_videos) = 1, 'viewer cannot delete';
end $$;

-- ── Other tenant: nothing visible or reachable ──────────────────────────────
select pg_temp.act_as('31000000-0000-0000-0000-00000000000b');
do $$
begin
  assert (select count(*) from public.reference_videos) = 0, 'no cross-tenant references';
  begin
    insert into public.reference_videos (workspace_id, name, storage_path, mime_type, size_bytes)
    values ((select ws from ctx), 'Intrusion', (select ws from ctx) || '/intrusion.mp4', 'video/mp4', 1);
    raise exception 'expected cross-tenant insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Worker RPCs are service-role-only ───────────────────────────────────────
select pg_temp.act_as('31000000-0000-0000-0000-00000000000c');
do $$
begin
  begin
    perform public.claim_reference_video('sneaky');
    raise exception 'expected worker RPC to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Worker lifecycle (service role) ─────────────────────────────────────────
reset role;
set role service_role;
do $$
declare
  ws uuid := (select ws from ctx);
  v public.reference_videos;
begin
  insert into public.reference_videos (workspace_id, name, storage_path, mime_type, size_bytes, upload_finalized_at)
  values (ws, 'Ready', ws || '/ready.mp4', 'video/mp4', 1, now());

  select * into v from public.claim_reference_video('worker-1');
  assert v.status = 'probing', 'claims and marks probing';
  assert public.complete_reference_video_probe(v.id, 'worker-1', 10, 1280, 720, 30, '{"cuts":[]}'::jsonb), 'completes probe';
  assert (select status from public.reference_videos where id = v.id) = 'probed', 'probed';

  insert into public.reference_videos (workspace_id, name, storage_path, mime_type, size_bytes, upload_finalized_at)
  values (ws, 'Bad', ws || '/bad.mp4', 'video/mp4', 1, now());
  select * into v from public.claim_reference_video('worker-1');
  assert public.fail_reference_video(v.id, 'boom'), 'fails';
  assert (select status from public.reference_videos where id = v.id) = 'failed', 'failed';
  assert (select count(*) from public.claim_reference_video('worker-1')) = 0, 'empty queue returns no rows';
end $$;

-- ── Storage policy: SELECT scoped to workspace folder; INSERT only to the expected path ──
reset role;
insert into storage.objects (bucket_id, name) values
  ('references', (select ws from ctx) || '/own.mp4'),
  ('references', (select other_ws from ctx) || '/other.mp4'),
  ('references', 'not-a-uuid/x.mp4');

set role authenticated;
select pg_temp.act_as('31000000-0000-0000-0000-00000000000d');
do $$
begin
  assert (select count(*) from storage.objects) = 1, 'viewer sees only own workspace references';
  assert (select name from storage.objects) like (select ws from ctx)::text || '/%', 'correct object';
end $$;

select pg_temp.act_as('31000000-0000-0000-0000-00000000000c');
do $$
declare ws uuid := (select ws from ctx);
begin
  -- Uploading to the exact path the row expects succeeds while the upload is pending.
  insert into storage.objects (bucket_id, name)
  values ('references', ws || '/51000000-0000-0000-0000-000000000001.mp4');
  assert (select count(*) from storage.objects) = 2, 'member uploads the expected path';

  -- Any other path is refused.
  begin
    insert into storage.objects (bucket_id, name) values ('references', ws || '/rogue.mp4');
    raise exception 'expected unexpected path insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

select pg_temp.act_as('31000000-0000-0000-0000-00000000000b');
do $$
begin
  assert (select count(*) from storage.objects) = 1, 'other tenant sees only its own workspace reference';
  assert (select name from storage.objects) like (select other_ws from ctx)::text || '/%', 'other tenant sees its own object';
end $$;

\echo 'analyzer RLS tests passed'
