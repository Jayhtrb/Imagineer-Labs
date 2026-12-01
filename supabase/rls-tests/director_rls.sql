-- AI Director: isolation, roles, immutable history, concurrency and approval.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('80000000-0000-0000-0000-00000000000a', 'owner@director.test',  '{"full_name":"Owner"}'),
  ('80000000-0000-0000-0000-00000000000b', 'other@director.test',  '{"full_name":"Other"}'),
  ('80000000-0000-0000-0000-00000000000c', 'member@director.test', '{"full_name":"Member"}'),
  ('80000000-0000-0000-0000-00000000000d', 'viewer@director.test', '{"full_name":"Viewer"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = '80000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = '80000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, '80000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from ctx
  union all
  select ws, '80000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from ctx;

insert into public.projects (id, workspace_id, name) values
  ('81000000-0000-0000-0000-000000000001', (select ws from ctx), 'Launch'),
  ('81000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'Theirs');
insert into public.video_compositions (id, workspace_id, project_id, name, spec, width, height, fps, duration_in_frames) values
  ('82000000-0000-0000-0000-000000000001', (select ws from ctx), '81000000-0000-0000-0000-000000000001', 'Built', '{}', 1920, 1080, 30, 300),
  ('82000000-0000-0000-0000-000000000002', (select other_ws from ctx), '81000000-0000-0000-0000-000000000002', 'Theirs', '{}', 1920, 1080, 30, 300);

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;

set role authenticated;
select pg_temp.act_as('80000000-0000-0000-0000-00000000000c');

do $$
declare
  ws uuid := (select ws from ctx);
  v1 uuid;
  v2 uuid;
  n integer;
begin
  insert into public.director_sessions (id, workspace_id, project_id, title)
  values ('83000000-0000-0000-0000-000000000001', ws, '81000000-0000-0000-0000-000000000001', 'Launch film');

  select id, version_number into v1, n from public.append_director_version('83000000-0000-0000-0000-000000000001', null, 'brief', 'Created', '{"docVersion":1}');
  assert n = 1, 'first version is 1';
  select id, version_number into v2, n from public.append_director_version('83000000-0000-0000-0000-000000000001', v1, 'concepts', 'Generated concepts', '{"docVersion":1,"concepts":[]}', 'Mock');
  assert n = 2, 'versions are numbered';
  assert (select current_version_id from public.director_sessions) = v2, 'current version advances';

  -- A stale parent is rejected instead of overwriting newer work.
  begin
    perform public.append_director_version('83000000-0000-0000-0000-000000000001', v1, 'edit', 'Stale edit', '{}');
    raise exception 'expected conflict';
  exception when serialization_failure then null;
  end;

  -- Versions are immutable; status pointers move only through RPCs.
  begin
    update public.director_versions set summary = 'tampered';
    raise exception 'expected version update to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.director_sessions set status = 'approved';
    raise exception 'expected direct status change to be denied';
  exception when insufficient_privilege then null;
  end;
  update public.director_sessions set title = 'Launch film v2';

  -- Cross-workspace project or composition references fail.
  begin
    insert into public.director_sessions (workspace_id, project_id, title) values (ws, '81000000-0000-0000-0000-000000000002', 'x');
    raise exception 'expected cross-tenant project to be rejected';
  exception when foreign_key_violation then null;
  end;
  begin
    perform public.approve_director_version('83000000-0000-0000-0000-000000000001', v2, '82000000-0000-0000-0000-000000000002');
    raise exception 'expected foreign composition to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.approve_director_version('83000000-0000-0000-0000-000000000001', v1, '82000000-0000-0000-0000-000000000001');
    raise exception 'expected old version approval to be rejected';
  exception when serialization_failure then null;
  end;

  perform public.approve_director_version('83000000-0000-0000-0000-000000000001', v2, '82000000-0000-0000-0000-000000000001');
  assert (select status from public.director_sessions) = 'approved', 'approved';
  assert (select approved_version_id from public.director_sessions) = v2, 'approved version recorded';

  -- Editing after approval reopens the session but keeps the approved version.
  perform public.append_director_version('83000000-0000-0000-0000-000000000001', v2, 'edit', 'Tweaked scene 2', '{"docVersion":1}');
  assert (select status from public.director_sessions) = 'draft', 'edits reopen review';
  assert (select approved_version_id from public.director_sessions) = v2, 'approval history kept';
  assert (select count(*) from public.director_versions) = 3, 'full history kept';

  -- Members can't change AI settings.
  begin
    insert into public.director_settings (workspace_id, model_chain) values (ws, '[]');
    raise exception 'expected member settings insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Viewer ──────────────────────────────────────────────────────────────────
select pg_temp.act_as('80000000-0000-0000-0000-00000000000d');
do $$
begin
  assert (select count(*) from public.director_versions) = 3, 'viewer reads history';
  begin
    perform public.append_director_version('83000000-0000-0000-0000-000000000001', (select current_version_id from public.director_sessions), 'edit', 'x', '{}');
    raise exception 'expected viewer edit to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Other tenant ────────────────────────────────────────────────────────────
select pg_temp.act_as('80000000-0000-0000-0000-00000000000b');
do $$
begin
  assert (select count(*) from public.director_sessions) = 0, 'no foreign sessions';
  assert (select count(*) from public.director_versions) = 0, 'no foreign history';
  begin
    perform public.append_director_version('83000000-0000-0000-0000-000000000001', null, 'edit', 'x', '{}');
    raise exception 'expected cross-tenant append to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Owner: settings, archive ────────────────────────────────────────────────
select pg_temp.act_as('80000000-0000-0000-0000-00000000000a');
do $$
declare ws uuid := (select ws from ctx);
begin
  insert into public.director_settings (workspace_id, model_chain, temperature)
  values (ws, '[{"connectionId":"mock","model":"mock-director-1"}]', 0.8);
  begin
    update public.director_settings set model_chain = '[1,2,3,4,5,6]';
    raise exception 'expected chain length check';
  exception when check_violation then null;
  end;
  perform public.archive_director_session('83000000-0000-0000-0000-000000000001');
  begin
    perform public.append_director_version('83000000-0000-0000-0000-000000000001', (select current_version_id from public.director_sessions), 'edit', 'x', '{}');
    raise exception 'expected archived session to be read-only';
  exception when invalid_parameter_value then null;
  end;
  perform public.archive_director_session('83000000-0000-0000-0000-000000000001', false);
  assert (select status from public.director_sessions) = 'draft', 'unarchived';
end $$;

reset role;
do $$
begin
  delete from public.projects where id = '81000000-0000-0000-0000-000000000001';
  assert (select count(*) from public.director_versions) = 0, 'history cascades with the project';
end $$;

\echo 'director RLS tests passed'
