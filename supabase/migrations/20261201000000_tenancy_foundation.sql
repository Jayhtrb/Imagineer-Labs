-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — tenancy foundation
--
-- Model: every user belongs to one or more *workspaces* (tenants). All tenant
-- data carries a `workspace_id` and is protected by Row Level Security using
-- membership helpers in the `private` schema.
--
--   auth.users ─1:1─ public.profiles
--   public.workspaces ─1:N─ public.workspace_members ─N:1─ auth.users
--   public.workspaces ─1:N─ public.projects          (example tenant table)
-- ════════════════════════════════════════════════════════════════════════════

-- Helpers live in a non-exposed schema so they are not callable via the REST API.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- ─── Types ──────────────────────────────────────────────────────────────────
-- Ordered least → most privileged. Keep in sync with packages/shared/src/tenancy/roles.ts
create type public.workspace_role as enum ('viewer', 'member', 'admin', 'owner');

create type public.project_status as enum ('draft', 'active', 'archived');

-- ─── Shared triggers ────────────────────────────────────────────────────────
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ─── Profiles ───────────────────────────────────────────────────────────────
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text check (char_length(full_name) <= 120),
  avatar_url text check (char_length(avatar_url) <= 2048),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

-- ─── Workspaces (tenants) ───────────────────────────────────────────────────
create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  slug text not null unique
    constraint workspaces_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger workspaces_set_updated_at
  before update on public.workspaces
  for each row execute function private.set_updated_at();

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.workspace_role not null default 'member',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index workspace_members_user_id_idx on public.workspace_members (user_id);

create trigger workspace_members_set_updated_at
  before update on public.workspace_members
  for each row execute function private.set_updated_at();

-- Every workspace keeps at least one owner. Cascading deletes (workspace or
-- user account removed) are allowed through.
create or replace function private.ensure_workspace_keeps_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and exists (select 1 from public.workspaces w where w.id = old.workspace_id)
     and exists (select 1 from auth.users u where u.id = old.user_id)
     and not exists (
       select 1 from public.workspace_members m
       where m.workspace_id = old.workspace_id
         and m.role = 'owner'
         and m.user_id <> old.user_id
     )
  then
    raise exception 'A workspace must keep at least one owner' using errcode = '23514';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger workspace_members_keep_owner
  before update or delete on public.workspace_members
  for each row execute function private.ensure_workspace_keeps_owner();

-- ─── Example tenant-scoped table ────────────────────────────────────────────
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  description text check (char_length(description) <= 2000),
  status public.project_status not null default 'draft',
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index projects_workspace_id_idx on public.projects (workspace_id);

create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function private.set_updated_at();

-- ─── Membership helpers (SECURITY DEFINER avoids RLS recursion) ─────────────
create or replace function private.workspace_role_of(target_workspace uuid)
returns public.workspace_role
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.workspace_members m
  where m.workspace_id = target_workspace
    and m.user_id = (select auth.uid());
$$;

create or replace function private.is_workspace_member(target_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.workspace_role_of(target_workspace) is not null;
$$;

create or replace function private.has_workspace_role(
  target_workspace uuid,
  minimum_role public.workspace_role
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.workspace_role_of(target_workspace) >= minimum_role, false);
$$;

create or replace function private.shares_workspace_with(other_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members mine
    join public.workspace_members theirs on theirs.workspace_id = mine.workspace_id
    where mine.user_id = (select auth.uid())
      and theirs.user_id = other_user
  );
$$;

revoke all on all functions in schema private from public;
grant execute on all functions in schema private to authenticated, service_role;

-- ─── Workspace creation RPC ─────────────────────────────────────────────────
-- Creates a workspace and makes the caller its owner atomically.
create or replace function public.create_workspace(workspace_name text, workspace_slug text)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  created public.workspaces;
begin
  if caller is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  insert into public.workspaces (name, slug, created_by)
  values (workspace_name, lower(workspace_slug), caller)
  returning * into created;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (created.id, caller, 'owner');

  return created;
end;
$$;

revoke all on function public.create_workspace(text, text) from public, anon;
grant execute on function public.create_workspace(text, text) to authenticated;

-- ─── New-user bootstrap: profile + personal workspace ───────────────────────
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  display_name text := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    split_part(coalesce(new.email, 'Creator'), '@', 1)
  );
  workspace_id uuid;
begin
  insert into public.profiles (id, full_name)
  values (new.id, left(display_name, 120));

  insert into public.workspaces (name, slug, created_by)
  values (
    left(display_name || '''s Workspace', 80),
    'ws-' || replace(new.id::text, '-', ''),
    new.id
  )
  returning id into workspace_id;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (workspace_id, new.id, 'owner');

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- ─── Row Level Security ─────────────────────────────────────────────────────
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.projects enable row level security;

-- Profiles: read your own and teammates'; update only your own.
create policy "profiles: read self and teammates"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or private.shares_workspace_with(id));

create policy "profiles: update self"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- Workspaces: members read; admins update; owners delete.
-- Creation goes through public.create_workspace().
create policy "workspaces: members read"
  on public.workspaces for select to authenticated
  using (private.is_workspace_member(id));

create policy "workspaces: admins update"
  on public.workspaces for update to authenticated
  using (private.has_workspace_role(id, 'admin'))
  with check (private.has_workspace_role(id, 'admin'));

create policy "workspaces: owners delete"
  on public.workspaces for delete to authenticated
  using (private.has_workspace_role(id, 'owner'));

-- Members: members read the roster; admins manage non-owner memberships;
-- owners manage everything. Users may always leave a workspace.
create policy "members: members read roster"
  on public.workspace_members for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "members: admins add"
  on public.workspace_members for insert to authenticated
  with check (
    private.has_workspace_role(workspace_id, 'owner')
    or (private.has_workspace_role(workspace_id, 'admin') and role <> 'owner')
  );

create policy "members: admins update"
  on public.workspace_members for update to authenticated
  using (
    private.has_workspace_role(workspace_id, 'owner')
    or (private.has_workspace_role(workspace_id, 'admin') and role <> 'owner')
  )
  with check (
    private.has_workspace_role(workspace_id, 'owner')
    or (private.has_workspace_role(workspace_id, 'admin') and role <> 'owner')
  );

create policy "members: admins remove or self leave"
  on public.workspace_members for delete to authenticated
  using (
    user_id = (select auth.uid())
    or private.has_workspace_role(workspace_id, 'owner')
    or (private.has_workspace_role(workspace_id, 'admin') and role <> 'owner')
  );

-- Projects: viewers read; members create/update; admins delete.
create policy "projects: members read"
  on public.projects for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "projects: members create"
  on public.projects for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "projects: members update"
  on public.projects for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "projects: admins delete"
  on public.projects for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

-- ─── Grants (RLS still applies) ─────────────────────────────────────────────
revoke all on public.profiles, public.workspaces, public.workspace_members, public.projects from anon;
grant select, update on public.profiles to authenticated;
grant select, update, delete on public.workspaces to authenticated;
grant select, insert, update, delete on public.workspace_members to authenticated;
grant select, insert, update, delete on public.projects to authenticated;
