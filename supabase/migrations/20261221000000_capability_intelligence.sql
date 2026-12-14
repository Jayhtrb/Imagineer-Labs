-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — P1: Intent → Capability Intelligence
--
-- production_blueprints   persisted, validated intent-to-capability plans:
--                         selected capabilities/skills/models/workflows, stage
--                         order, missing requirements + alternatives and a
--                         cost estimate (only from configured prices).
-- capability_evaluations  static assessment of external integrations (MCP
--                         connectors) and non-builtin skills before activation.
--                         Assessment NEVER approves anything by itself: a human
--                         reviewer must approve or reject. Connector approvals
--                         require admin; skill approvals may be done by a member.
--
-- Permissions: viewer = read · member = create/use/appraise skills ·
-- admin = appraise connectors/delete. Nothing here executes untrusted code.
-- ════════════════════════════════════════════════════════════════════════════

create table public.production_blueprints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  channel_profile_id uuid references public.channel_profiles (id) on delete set null,
  channel_profile_version integer,
  intent text not null check (char_length(intent) between 3 and 3000),
  title text not null check (char_length(title) between 1 and 200),
  format jsonb not null default '{}'::jsonb
    check (jsonb_typeof(format) = 'object' and pg_column_size(format) <= 65536),
  blueprint jsonb not null
    check (jsonb_typeof(blueprint) = 'object' and pg_column_size(blueprint) <= 1000000),
  status text not null default 'planned' check (status in ('planned', 'used', 'archived')),
  production_run_id uuid references public.production_runs (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index production_blueprints_workspace_idx
  on public.production_blueprints (workspace_id, created_at desc);

create trigger production_blueprints_set_updated_at
  before update on public.production_blueprints
  for each row execute function private.set_updated_at();

alter table public.production_blueprints enable row level security;

create policy "production_blueprints: members read"
  on public.production_blueprints for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "production_blueprints: members create"
  on public.production_blueprints for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "production_blueprints: members use"
  on public.production_blueprints for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "production_blueprints: admins delete"
  on public.production_blueprints for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.production_blueprints from anon, authenticated;
grant select, insert, update, delete on public.production_blueprints to authenticated;

-- ─── Capability evaluations ─────────────────────────────────────────────────

create table public.capability_evaluations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  target_type text not null check (target_type in ('connector', 'skill')),
  target_id uuid not null,
  target_key text not null check (target_key in ('connector:' || target_id::text, 'skill:' || target_id::text)),
  target_name text not null check (char_length(target_name) between 1 and 160),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  risk text not null default 'medium' check (risk in ('low', 'medium', 'high')),
  findings jsonb not null default '[]'::jsonb check (jsonb_typeof(findings) = 'array'),
  recommended_status text not null default 'pending' check (recommended_status in ('pending', 'rejected')),
  summary text check (summary is null or char_length(summary) <= 600),
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, target_key)
);

create index capability_evaluations_workspace_idx
  on public.capability_evaluations (workspace_id, status, updated_at desc);

create trigger capability_evaluations_set_updated_at
  before update on public.capability_evaluations
  for each row execute function private.set_updated_at();

alter table public.capability_evaluations enable row level security;

create policy "capability_evaluations: members read"
  on public.capability_evaluations for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "capability_evaluations: members create pending"
  on public.capability_evaluations for insert to authenticated
  with check (
    private.has_workspace_role(workspace_id, 'member')
    and status = 'pending'
    and reviewed_at is null
    and reviewed_by is null
  );

-- Admins review connector (external integration) evaluations; workspace
-- members may approve/reject their own skill content. Nothing is auto-approved.
create policy "capability_evaluations: admins or skill members review"
  on public.capability_evaluations for update to authenticated
  using (
    private.has_workspace_role(workspace_id, 'admin')
    or (target_type = 'skill' and private.has_workspace_role(workspace_id, 'member'))
  )
  with check (
    private.has_workspace_role(workspace_id, 'member')
    and status in ('pending', 'approved', 'rejected')
    and ((status = 'pending') = (reviewed_at is null))
  );

create policy "capability_evaluations: admins delete"
  on public.capability_evaluations for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.capability_evaluations from anon, authenticated;
grant select, insert, update, delete on public.capability_evaluations to authenticated;
