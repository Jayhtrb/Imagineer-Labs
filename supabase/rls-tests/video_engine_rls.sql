-- Video engine isolation, permissions and render-queue lifecycle.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('30000000-0000-0000-0000-00000000000a', 'owner@video.test',  '{"full_name":"Owner"}'),
  ('30000000-0000-0000-0000-00000000000b', 'other@video.test',  '{"full_name":"Other"}'),
  ('30000000-0000-0000-0000-00000000000c', 'member@video.test', '{"full_name":"Member"}'),
  ('30000000-0000-0000-0000-00000000000d', 'viewer@video.test', '{"full_name":"Viewer"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = '30000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = '30000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, '30000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from ctx
  union all
  select ws, '30000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from ctx;

insert into public.projects (id, workspace_id, name) values
  ('40000000-0000-0000-0000-000000000001', (select ws from ctx), 'Launch'),
  ('40000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'Other project');

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;

-- ── Member creates and edits compositions ────────────────────────────────────
set role authenticated;
select pg_temp.act_as('30000000-0000-0000-0000-00000000000c');

do $$
declare ws uuid := (select ws from ctx);
begin
  insert into public.video_compositions (id, workspace_id, project_id, name, spec, width, height, fps, duration_in_frames)
  values ('50000000-0000-0000-0000-000000000001', ws, '40000000-0000-0000-0000-000000000001', 'Teaser',
          '{"schemaVersion":1,"name":"Teaser"}', 1280, 720, 30, 300);
  assert (select created_by from public.video_compositions) = '30000000-0000-0000-0000-00000000000c', 'creator recorded';

  update public.video_compositions set name = 'Teaser v2', duration_in_frames = 360;
  assert (select name from public.video_compositions) = 'Teaser v2', 'member edits';

  -- Ownership columns cannot be changed.
  begin
    update public.video_compositions set workspace_id = (select other_ws from ctx);
    raise exception 'expected workspace_id update to be denied';
  exception when insufficient_privilege then null;
  end;

  -- Cannot attach a composition to another workspace's project.
  begin
    insert into public.video_compositions (workspace_id, project_id, name, spec, width, height, fps, duration_in_frames)
    values (ws, '40000000-0000-0000-0000-000000000002', 'Cross', '{}', 1280, 720, 30, 10);
    raise exception 'expected cross-workspace project to be rejected';
  exception when foreign_key_violation then null;
  end;

  -- Database guards mirror the schema limits.
  begin
    insert into public.video_compositions (workspace_id, project_id, name, spec, width, height, fps, duration_in_frames)
    values (ws, '40000000-0000-0000-0000-000000000001', 'Odd', '{}', 1281, 720, 30, 10);
    raise exception 'expected odd width to be rejected';
  exception when check_violation then null;
  end;
  begin
    insert into public.video_compositions (workspace_id, project_id, name, spec, width, height, fps, duration_in_frames)
    values (ws, '40000000-0000-0000-0000-000000000001', 'Array', '[]', 1280, 720, 30, 10);
    raise exception 'expected non-object spec to be rejected';
  exception when check_violation then null;
  end;
end $$;

-- ── Render queue: request, snapshot, limit, cancel ──────────────────────────
do $$
declare
  job uuid;
begin
  job := public.request_render_job('50000000-0000-0000-0000-000000000001');
  assert (select status from public.render_jobs where id = job) = 'queued', 'job queued';
  assert (select requested_by from public.render_jobs where id = job) = '30000000-0000-0000-0000-00000000000c', 'requester recorded';

  -- Later edits don't change the queued snapshot.
  update public.video_compositions set spec = '{"schemaVersion":1,"name":"Changed"}';
  assert (select spec ->> 'name' from public.render_jobs where id = job) = 'Teaser', 'spec snapshotted';

  perform public.request_render_job('50000000-0000-0000-0000-000000000001');
  perform public.request_render_job('50000000-0000-0000-0000-000000000001');
  begin
    perform public.request_render_job('50000000-0000-0000-0000-000000000001');
    raise exception 'expected concurrency limit';
  exception when program_limit_exceeded then null;
  end;

  assert public.cancel_render_job(job), 'member cancels';
  assert not public.cancel_render_job(job), 'cancel is idempotent';
  assert (select status from public.render_jobs where id = job) = 'canceled', 'job canceled';
  -- A slot freed up.
  perform public.request_render_job('50000000-0000-0000-0000-000000000001');

  -- Users cannot write render jobs or call worker RPCs.
  begin
    update public.render_jobs set status = 'succeeded';
    raise exception 'expected direct job update to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.claim_render_job('sneaky');
    raise exception 'expected worker RPC to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Viewer: read-only ───────────────────────────────────────────────────────
select pg_temp.act_as('30000000-0000-0000-0000-00000000000d');
do $$
begin
  assert (select count(*) from public.video_compositions) = 1, 'viewer reads compositions';
  assert (select count(*) from public.render_jobs) = 4, 'viewer reads jobs';
  update public.video_compositions set name = 'Viewer edit';
  assert (select name from public.video_compositions) = 'Teaser v2', 'viewer cannot edit';
  begin
    perform public.request_render_job('50000000-0000-0000-0000-000000000001');
    raise exception 'expected viewer render request to be denied';
  exception when insufficient_privilege then null;
  end;
  delete from public.video_compositions;
  assert (select count(*) from public.video_compositions) = 1, 'viewer cannot delete';
end $$;

-- ── Other tenant: nothing visible or reachable ──────────────────────────────
select pg_temp.act_as('30000000-0000-0000-0000-00000000000b');
do $$
begin
  assert (select count(*) from public.video_compositions) = 0, 'no cross-tenant compositions';
  assert (select count(*) from public.render_jobs) = 0, 'no cross-tenant jobs';
  begin
    perform public.request_render_job('50000000-0000-0000-0000-000000000001');
    raise exception 'expected cross-tenant render to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cancel_render_job((select id from public.render_jobs limit 1));
    raise exception 'expected not found';
  exception when no_data_found then null;
  end;
  begin
    insert into public.video_compositions (workspace_id, project_id, name, spec, width, height, fps, duration_in_frames)
    values ((select ws from ctx), '40000000-0000-0000-0000-000000000001', 'Intrusion', '{}', 1280, 720, 30, 10);
    raise exception 'expected cross-tenant insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Worker lifecycle (service role) ─────────────────────────────────────────
reset role;
set role service_role;
do $$
declare
  ws uuid := (select ws from ctx);
  j public.render_jobs;
  oldest uuid;
begin
  select id into oldest from public.render_jobs where status = 'queued' order by created_at, id limit 1;
  select * into j from public.claim_render_job('worker-1');
  assert j.id = oldest and j.status = 'rendering' and j.attempts = 1, 'claims oldest queued job';

  assert public.update_render_job_progress(j.id, 'worker-1', 0.5), 'heartbeat accepted';
  assert not public.update_render_job_progress(j.id, 'worker-2', 0.9), 'other workers cannot update';
  assert (select progress from public.render_jobs where id = j.id) = 0.5, 'progress stored';

  begin
    perform public.complete_render_job(j.id, 'worker-1', (select other_ws from ctx) || '/x.mp4', 10, 5);
    raise exception 'expected cross-workspace output path to be rejected';
  exception when invalid_parameter_value then null;
  end;
  assert public.complete_render_job(j.id, 'worker-1', ws || '/' || j.id || '.mp4', 12345, 900), 'completes';
  assert (select status from public.render_jobs where id = j.id) = 'succeeded', 'job succeeded';

  -- Retryable failure goes back to the queue; final failure sticks.
  select * into j from public.claim_render_job('worker-1');
  -- Leave only this job in the queue so the reclaim is deterministic.
  update public.render_jobs set status = 'canceled' where status = 'queued';
  assert public.fail_render_job(j.id, 'worker-1', 'temporary', true), 'retry';
  assert (select status from public.render_jobs where id = j.id) = 'queued', 'requeued';
  select * into j from public.claim_render_job('worker-1');
  assert j.attempts = 2, 'attempt counted';
  assert public.fail_render_job(j.id, 'worker-1', 'boom', false), 'fail';
  assert (select status from public.render_jobs where id = j.id) = 'failed', 'failed';

  -- Canceled jobs tell the worker to stop.
  insert into public.render_jobs (workspace_id, composition_name, spec, width, height, fps, duration_in_frames)
  values (ws, 'Cancel me', '{}', 16, 16, 1, 1);
  select * into j from public.claim_render_job('worker-1');
  assert j.composition_name = 'Cancel me', 'claimed new job';
  update public.render_jobs set status = 'canceled' where id = j.id;
  assert not public.update_render_job_progress(j.id, 'worker-1', 0.2), 'canceled job stops worker';
  assert not public.complete_render_job(j.id, 'worker-1', ws || '/c.mp4', 1, 1), 'cannot complete canceled job';

  -- Stale jobs are reclaimed, then failed after three attempts.
  insert into public.render_jobs (workspace_id, composition_name, spec, width, height, fps, duration_in_frames, status, attempts, worker_id, locked_at)
  values (ws, 'Stale', '{}', 16, 16, 1, 1, 'rendering', 1, 'dead-worker', now() - interval '1 hour');
  select * into j from public.claim_render_job('worker-1', 60);
  assert j.composition_name = 'Stale' and j.attempts = 2 and j.worker_id = 'worker-1', 'stale job reclaimed';
  update public.render_jobs set locked_at = now() - interval '1 hour', attempts = 3 where id = j.id;
  perform public.claim_render_job('worker-1', 60);
  assert (select status from public.render_jobs where id = j.id) = 'failed', 'stale job failed after max attempts';

  assert (select count(*) from public.claim_render_job('worker-1')) = 0, 'empty queue returns no rows';
end $$;

-- ── Storage policy ──────────────────────────────────────────────────────────
reset role;
insert into storage.objects (bucket_id, name) values
  ('renders', (select ws from ctx) || '/a.mp4'),
  ('renders', (select other_ws from ctx) || '/b.mp4'),
  ('renders', 'not-a-uuid/c.mp4');

set role authenticated;
select pg_temp.act_as('30000000-0000-0000-0000-00000000000d');
do $$
begin
  assert (select count(*) from storage.objects) = 1, 'viewer sees only own workspace renders';
  assert (select name from storage.objects) like (select ws from ctx)::text || '/%', 'correct object';
end $$;
select pg_temp.act_as('30000000-0000-0000-0000-00000000000b');
do $$
begin
  assert (select count(*) from storage.objects) = 1, 'other tenant sees only its own renders';
end $$;

-- ── Deletion: creators/admins; renders survive composition removal ─────────
select pg_temp.act_as('30000000-0000-0000-0000-00000000000a');
do $$
begin
  delete from public.video_compositions where id = '50000000-0000-0000-0000-000000000001';
  assert (select count(*) from public.video_compositions) = 0, 'admin deletes';
  assert (select count(*) from public.render_jobs where composition_id is null) >= 5, 'render history kept';
end $$;

\echo 'video engine RLS tests passed'
