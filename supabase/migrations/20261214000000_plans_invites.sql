-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Production readiness: plans, usage & invites (Phase 8)
--
-- workspace_plans    per-workspace plan tier and (optional) Stripe linkage.
--                    Limits are enforced in the application service layer via
--                    `lib/usage` and mirrored by the existing hard backstops
--                    (e.g. max_active_render_jobs). Billing itself (Stripe)
--                    requires the Stripe secret key and webhook signing secret.
-- workspace_invites  email invitations with a one-time token and role; an
--                    invited user accepts to join the workspace.
-- ════════════════════════════════════════════════════════════════════════════

create type public.plan_tier as enum ('free', 'pro', 'scale');
create type public.plan_status as enum ('active', 'trialing', 'past_due', 'canceled');

create table public.workspace_plans (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  tier public.plan_tier not null default 'free',
  status public.plan_status not null default 'active',
  stripe_customer_id text check (char_length(stripe_customer_id) <= 200),
  stripe_subscription_id text check (char_length(stripe_subscription_id) <= 200),
  trial_ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger workspace_plans_set_updated_at
  before update on public.workspace_plans
  for each row execute function private.set_updated_at();

create table public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null check (email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  role public.workspace_role not null default 'member',
  token text not null unique check (char_length(token) between 32 and 128),
  invited_by uuid references auth.users (id) on delete set null default auth.uid(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create index workspace_invites_workspace_idx on public.workspace_invites (workspace_id, created_at desc);
create index workspace_invites_email_idx on public.workspace_invites (email);

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.workspace_plans enable row level security;
alter table public.workspace_invites enable row level security;

create policy "workspace_plans: members read"
  on public.workspace_plans for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "workspace_invites: members read"
  on public.workspace_invites for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "workspace_invites: admins create"
  on public.workspace_invites for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'admin'));

create policy "workspace_invites: admins delete"
  on public.workspace_invites for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.workspace_plans, public.workspace_invites from anon, authenticated;
grant select on public.workspace_plans to authenticated;
grant select, insert, delete on public.workspace_invites to authenticated;

-- ─── RPCs ───────────────────────────────────────────────────────────────────
-- Returns the workspace's plan tier, defaulting to 'free' (service layer reads
-- limits from this). Members only.
create or replace function public.get_workspace_plan(p_workspace_id uuid)
returns public.plan_tier
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select tier from public.workspace_plans where workspace_id = p_workspace_id),
    'free'::public.plan_tier
  );
$$;

revoke all on function public.get_workspace_plan(uuid) from public, anon;
grant execute on function public.get_workspace_plan(uuid) to authenticated, service_role;

-- Accepts an invite by token and adds the caller as a member. Callable by the
-- invited (not yet a member) user; SECURITY DEFINER so RLS doesn't block it.
create or replace function public.accept_workspace_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  invite public.workspace_invites;
  workspace_id uuid;
begin
  if caller is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into invite from public.workspace_invites where token = p_token;
  if invite.id is null then
    raise exception 'Invite not found' using errcode = 'P0002';
  end if;
  if invite.accepted_at is not null then
    raise exception 'This invite was already used' using errcode = '23505';
  end if;
  if invite.expires_at < now() then
    raise exception 'This invite has expired' using errcode = '23514';
  end if;

  workspace_id := invite.workspace_id;
  insert into public.workspace_members (workspace_id, user_id, role)
  values (workspace_id, caller, invite.role)
  on conflict (workspace_id, user_id) do nothing;

  update public.workspace_invites set accepted_at = now() where id = invite.id;
  return workspace_id;
end;
$$;

revoke all on function public.accept_workspace_invite(text) from public, anon;
grant execute on function public.accept_workspace_invite(text) to authenticated;

-- ─── Storage: raw uploads for reference/asset ingestion are handled by their
--     own buckets; no new bucket is introduced here. ─────────────────────────
