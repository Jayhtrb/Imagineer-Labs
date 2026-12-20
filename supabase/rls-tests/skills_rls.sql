-- Skill Library & Virality Lab: builtin vs workspace skills, member write
-- scoping, review isolation, and admin-only deletes.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('90000000-0000-0000-0000-00000000000a', 'owner@skills.test',  '{"full_name":"Owner"}'),
  ('90000000-0000-0000-0000-00000000000b', 'other@skills.test',  '{"full_name":"Other"}'),
  ('90000000-0000-0000-0000-00000000000c', 'member@skills.test', '{"full_name":"Member"}'),
  ('90000000-0000-0000-0000-00000000000d', 'viewer@skills.test', '{"full_name":"Viewer"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = '90000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = '90000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, '90000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from ctx
  union all
  select ws, '90000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from ctx;

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;

set role authenticated;

-- ── Any authenticated user reads the built-in library ───────────────────────
select pg_temp.act_as('90000000-0000-0000-0000-00000000000d');
do $$
begin
  assert (select count(*) from public.skills where workspace_id is null) >= 8,
    'viewer sees the built-in skills';
  assert exists (
    select 1 from public.skills
    where workspace_id is null and source = 'builtin'
      and name = 'Explainer Video Style Direction'
  ), 'Explainer Video built-in skill is seeded';
  assert exists (
    select 1 from public.skills
    where workspace_id is null and source = 'builtin'
      and name = 'Rigby2D Character Animation'
  ), 'Rigby2D built-in skill is seeded';
end $$;

-- ── Member: create, update, read ────────────────────────────────────────────
select pg_temp.act_as('90000000-0000-0000-0000-00000000000c');
do $$
declare ws uuid := (select ws from ctx);
begin
  insert into public.skills (workspace_id, name, kind, description, content, source)
  values (ws, 'Member Skill', 'hook', 'A workspace hook.', '{"beats":[{"beat":"question"}]}', 'user');
  assert (select count(*) from public.skills where workspace_id = ws) = 1,
    'member created a workspace skill';

  insert into public.virality_reviews (workspace_id, target_type, content)
  values (ws, 'hook', '{"text":"hi"}');
  assert (select count(*) from public.virality_reviews where workspace_id = ws) = 1,
    'member created a review';

  update public.skills set description = 'updated' where workspace_id = ws and name = 'Member Skill';
  assert (select description from public.skills where name = 'Member Skill') = 'updated',
    'member updated their workspace skill';

  update public.virality_reviews set status = 'completed', scores = '{"overall":50}' where workspace_id = ws;
  assert (select status from public.virality_reviews where workspace_id = ws) = 'completed',
    'member updated the review (run-review update path)';

  -- Delete is admin-only; built-in skills are never editable. RLS filters these
  -- rows silently, so assert the data is unchanged rather than expecting an error.
  delete from public.skills where workspace_id = ws and name = 'Member Skill';
  assert (select count(*) from public.skills where workspace_id = ws and name = 'Member Skill') = 1,
    'member cannot delete a workspace skill';
  delete from public.virality_reviews where workspace_id = ws;
  assert (select count(*) from public.virality_reviews where workspace_id = ws) = 1,
    'member cannot delete a review';
  update public.skills set name = 'hijacked' where workspace_id is null;
  assert (select count(*) from public.skills where name = 'hijacked') = 0,
    'built-in skills are not editable';
end $$;

-- ── Viewer: read, but no writes ─────────────────────────────────────────────
select pg_temp.act_as('90000000-0000-0000-0000-00000000000d');
do $$
declare ws uuid := (select ws from ctx);
begin
  assert (select count(*) from public.skills where workspace_id = ws) = 1,
    'viewer reads workspace skills';
  assert (select count(*) from public.virality_reviews where workspace_id = ws) = 1,
    'viewer reads workspace reviews';

  begin
    insert into public.skills (workspace_id, name, kind, content) values (ws, 'nope', 'hook', '{}');
    raise exception 'expected viewer skill insert to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.virality_reviews (workspace_id, target_type, content) values (ws, 'hook', '{}');
    raise exception 'expected viewer review insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Other tenant: built-in only, no foreign data ────────────────────────────
select pg_temp.act_as('90000000-0000-0000-0000-00000000000b');
do $$
declare ws uuid := (select ws from ctx);
begin
  assert (select count(*) from public.skills where workspace_id is null) >= 8,
    'other tenant sees built-in skills';
  assert (select count(*) from public.skills where workspace_id = ws) = 0,
    'other tenant sees no foreign skills';
  assert (select count(*) from public.virality_reviews where workspace_id = ws) = 0,
    'other tenant sees no foreign reviews';

  begin
    insert into public.skills (workspace_id, name, kind, content) values (ws, 'intrusion', 'hook', '{}');
    raise exception 'expected cross-tenant skill insert to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.virality_reviews (workspace_id, target_type, content) values (ws, 'hook', '{}');
    raise exception 'expected cross-tenant review insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Owner: delete ───────────────────────────────────────────────────────────
select pg_temp.act_as('90000000-0000-0000-0000-00000000000a');
do $$
declare ws uuid := (select ws from ctx);
begin
  delete from public.skills where workspace_id = ws and name = 'Member Skill';
  assert (select count(*) from public.skills where workspace_id = ws) = 0,
    'owner deleted a workspace skill';
  delete from public.virality_reviews where workspace_id = ws;
  assert (select count(*) from public.virality_reviews where workspace_id = ws) = 0,
    'owner deleted a review';
end $$;

-- ── Anonymous users have no grants ──────────────────────────────────────────
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$
begin
  begin
    perform 1 from public.skills;
    raise exception 'expected anon skills read to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.virality_reviews;
    raise exception 'expected anon reviews read to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Cascade on workspace delete ─────────────────────────────────────────────
reset role;
do $$
declare ws uuid := (select other_ws from ctx);
begin
  insert into public.skills (workspace_id, name, kind, content) values (ws, 'Cascade Skill', 'hook', '{"beats":[]}');
  insert into public.virality_reviews (workspace_id, target_type, content) values (ws, 'hook', '{"text":"x"}');
  delete from public.workspaces where id = ws;
  assert (select count(*) from public.skills where workspace_id = ws) = 0,
    'skills cascade with the workspace';
  assert (select count(*) from public.virality_reviews where workspace_id = ws) = 0,
    'reviews cascade with the workspace';
end $$;

\echo 'skills RLS tests passed'
