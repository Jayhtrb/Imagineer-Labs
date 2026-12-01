-- Tenant-isolation assertions. Run by scripts/test-migrations.sh.
\set ON_ERROR_STOP on

-- Fixtures (as superuser): two users → two personal workspaces via trigger.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000000a', 'alice@example.test', '{"full_name":"Alice"}'),
  ('00000000-0000-0000-0000-00000000000b', 'bob@example.test', '{}');

do $$
begin
  assert (select count(*) from public.profiles) = 2, 'profiles provisioned';
  assert (select count(*) from public.workspaces) = 2, 'personal workspaces provisioned';
  assert (select count(*) from public.workspace_members where role = 'owner') = 2, 'owners provisioned';
  assert (select full_name from public.profiles where id = '00000000-0000-0000-0000-00000000000b') = 'bob',
    'display name falls back to email local part';
end $$;

-- ── Act as Alice ─────────────────────────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

do $$
declare
  ws uuid;
begin
  assert (select count(*) from public.workspaces) = 1, 'alice sees only her workspace';
  assert (select count(*) from public.profiles) = 1, 'alice sees only her own profile';

  select id into ws from public.workspaces;
  insert into public.projects (workspace_id, name) values (ws, 'Launch film');
  assert (select count(*) from public.projects) = 1, 'alice can create projects';

  perform public.create_workspace('Studio Two', 'studio-two');
  assert (select count(*) from public.workspaces) = 2, 'create_workspace adds membership';
end $$;

-- Alice cannot write into Bob's workspace.
do $$
declare
  bob_ws uuid;
begin
  reset role;
  select workspace_id into bob_ws from public.workspace_members
    where user_id = '00000000-0000-0000-0000-00000000000b';
  set role authenticated;
  begin
    insert into public.projects (workspace_id, name) values (bob_ws, 'Intrusion');
    raise exception 'expected RLS violation';
  exception when insufficient_privilege then
    null; -- expected
  end;
end $$;

-- Sole owner cannot leave or be demoted.
do $$
begin
  begin
    update public.workspace_members set role = 'admin'
      where user_id = '00000000-0000-0000-0000-00000000000a'
        and workspace_id = (select id from public.workspaces where slug = 'studio-two');
    raise exception 'expected last-owner protection';
  exception when check_violation then
    null; -- expected
  end;
end $$;

-- ── Act as Bob ───────────────────────────────────────────────────────────────
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);

do $$
begin
  assert (select count(*) from public.projects) = 0, 'bob cannot see alice''s projects';
  assert (select count(*) from public.workspaces) = 1, 'bob sees only his workspace';
  update public.workspaces set name = 'Hijacked' where slug = 'studio-two';
  assert (select count(*) from public.workspaces where name = 'Hijacked') = 0, 'bob cannot rename others'' workspaces';
end $$;

-- ── Anonymous users see nothing ─────────────────────────────────────────────
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$
begin
  begin
    perform 1 from public.projects;
    raise exception 'expected anon to be denied';
  exception when insufficient_privilege then
    null; -- expected
  end;
end $$;

-- ── Account deletion cascades cleanly ───────────────────────────────────────
reset role;
delete from auth.users where id = '00000000-0000-0000-0000-00000000000b';
delete from public.workspaces where slug = 'studio-two';

do $$
begin
  assert (select count(*) from public.workspace_members
          where user_id = '00000000-0000-0000-0000-00000000000b') = 0, 'memberships cascade on user delete';
end $$;

\echo 'tenancy RLS tests passed'
