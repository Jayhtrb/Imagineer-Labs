-- Code Mode: revisions, automatic checkpoints, stale-write protection, rollback, isolation.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('90000000-0000-0000-0000-00000000000a', 'owner@code.test',  '{"full_name":"Owner"}'),
  ('90000000-0000-0000-0000-00000000000b', 'other@code.test',  '{"full_name":"Other"}'),
  ('90000000-0000-0000-0000-00000000000c', 'member@code.test', '{"full_name":"Member"}'),
  ('90000000-0000-0000-0000-00000000000d', 'viewer@code.test', '{"full_name":"Viewer"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = '90000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = '90000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, '90000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from ctx
  union all
  select ws, '90000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from ctx;

insert into public.projects (id, workspace_id, name) values
  ('91000000-0000-0000-0000-000000000001', (select ws from ctx), 'Launch'),
  ('91000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'Theirs');

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;

set role authenticated;
select pg_temp.act_as('90000000-0000-0000-0000-00000000000c');

do $$
declare
  ws uuid := (select ws from ctx);
  cid uuid := '92000000-0000-0000-0000-000000000001';
  r integer;
  cp uuid;
begin
  insert into public.video_compositions (id, workspace_id, project_id, name, spec, width, height, fps, duration_in_frames, last_change_source, last_change_summary)
  values (cid, ws, '91000000-0000-0000-0000-000000000001', 'Film', '{"v":1}', 1920, 1080, 30, 300, 'director', 'Built by the AI Director');
  assert (select revision from public.video_compositions where id = cid) = 1, 'starts at revision 1';
  assert (select last_change_source from public.video_compositions where id = cid) = 'director', 'creation source kept';

  r := public.save_composition(cid, 1, 'Film', '{"v":2}', 1920, 1080, 30::smallint, 300, 'code', 'Edited in Code Mode');
  assert r = 2, 'save bumps revision';
  assert (select count(*) from public.composition_checkpoints) = 1, 'replaced revision checkpointed';
  assert (select spec from public.composition_checkpoints where revision = 1) = '{"v":1}', 'checkpoint holds old spec';
  assert (select source from public.composition_checkpoints where revision = 1) = 'director', 'checkpoint keeps how it was made';
  assert (select last_change_source from public.video_compositions where id = cid) = 'code', 'current source recorded';

  -- A stale revision never overwrites newer work.
  begin
    perform public.save_composition(cid, 1, 'Film', '{"v":"stale"}', 1920, 1080, 30::smallint, 300, 'code');
    raise exception 'expected conflict';
  exception when serialization_failure then null;
  end;
  assert (select spec from public.video_compositions where id = cid) = '{"v":2}', 'newer work intact';

  begin
    perform public.save_composition(cid, 2, 'Film', '{}', 1920, 1080, 30::smallint, 300, 'Bad Source!');
    raise exception 'expected invalid source';
  exception when invalid_parameter_value then null;
  end;

  -- Legacy direct updates are still versioned and checkpointed.
  update public.video_compositions set spec = '{"v":3}' where id = cid;
  assert (select revision from public.video_compositions where id = cid) = 3, 'direct update bumps revision';
  assert (select last_change_source from public.video_compositions where id = cid) = 'edit', 'direct update labelled';
  assert (select count(*) from public.composition_checkpoints) = 2, 'direct update checkpointed';

  -- Non-content updates don't create revisions.
  update public.video_compositions set fps = 30 where id = cid;
  assert (select revision from public.video_compositions where id = cid) = 3, 'no-op change keeps revision';

  -- Clients can't forge revisions or write checkpoints.
  begin
    update public.video_compositions set revision = 99 where id = cid;
    raise exception 'expected revision update to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.composition_checkpoints (workspace_id, composition_id, revision, source, name, spec, width, height, fps, duration_in_frames, authored_at)
    values (ws, cid, 50, 'code', 'Fake', '{}', 2, 2, 1, 1, now());
    raise exception 'expected checkpoint insert to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.composition_checkpoints set spec = '{"tampered":true}';
    raise exception 'expected checkpoint update to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.composition_checkpoints;
    raise exception 'expected checkpoint delete to be denied';
  exception when insufficient_privilege then null;
  end;

  -- Rollback to revision 1 creates revision 4 and is itself undoable.
  select id into cp from public.composition_checkpoints where revision = 1;
  begin
    perform public.restore_composition_checkpoint(cp, 2);
    raise exception 'expected stale restore to conflict';
  exception when serialization_failure then null;
  end;
  r := public.restore_composition_checkpoint(cp, 3);
  assert r = 4, 'restore is a new revision';
  assert (select spec from public.video_compositions where id = cid) = '{"v":1}', 'restored content';
  assert (select last_change_source from public.video_compositions where id = cid) = 'restore', 'restore labelled';
  assert (select spec from public.composition_checkpoints where revision = 3) = '{"v":3}', 'pre-restore state kept';
  assert (select count(*) from public.composition_checkpoints) = 3, 'history only grows';
end $$;

-- ── Render jobs record the revision ─────────────────────────────────────────
do $$
declare job uuid;
begin
  job := public.request_render_job('92000000-0000-0000-0000-000000000001');
  assert (select composition_revision from public.render_jobs where id = job) = 4, 'render pins revision';
end $$;

-- ── Viewer ──────────────────────────────────────────────────────────────────
select pg_temp.act_as('90000000-0000-0000-0000-00000000000d');
do $$
begin
  assert (select count(*) from public.composition_checkpoints) = 3, 'viewer reads history';
  begin
    perform public.save_composition('92000000-0000-0000-0000-000000000001', 4, 'Film', '{}', 1920, 1080, 30::smallint, 300, 'code');
    raise exception 'expected viewer save to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.restore_composition_checkpoint((select id from public.composition_checkpoints where revision = 2), 4);
    raise exception 'expected viewer restore to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Other tenant ────────────────────────────────────────────────────────────
select pg_temp.act_as('90000000-0000-0000-0000-00000000000b');
do $$
declare cp uuid;
begin
  assert (select count(*) from public.composition_checkpoints) = 0, 'no foreign history';
  begin
    perform public.save_composition('92000000-0000-0000-0000-000000000001', 4, 'Mine', '{}', 1920, 1080, 30::smallint, 300, 'code');
    raise exception 'expected cross-tenant save to be denied';
  exception when insufficient_privilege then null;
  end;
  -- Even with a leaked checkpoint id, restore is denied.
  reset role;
  select id into cp from public.composition_checkpoints where revision = 2;
  set role authenticated;
  begin
    perform public.restore_composition_checkpoint(cp, 4);
    raise exception 'expected cross-tenant restore to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Retention ───────────────────────────────────────────────────────────────
reset role;
create or replace function private.max_composition_checkpoints() returns integer
language sql immutable set search_path = '' as $$ select 3 $$;
do $$
declare i integer;
begin
  for i in 1..5 loop
    update public.video_compositions set spec = jsonb_build_object('loop', i)
     where id = '92000000-0000-0000-0000-000000000001';
  end loop;
  assert (select count(*) from public.composition_checkpoints) <= 4, 'old checkpoints pruned';
  assert (select max(revision) from public.composition_checkpoints) = 8, 'newest kept';

  delete from public.projects where id = '91000000-0000-0000-0000-000000000001';
  assert (select count(*) from public.composition_checkpoints) = 0, 'history cascades with the composition';
end $$;

\echo 'code mode RLS tests passed'
