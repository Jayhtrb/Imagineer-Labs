-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — P0 Production Intelligence Foundation
--
-- Generic, persisted production workflow:
--   channel_profiles     versioned brand/channel contracts (approved rows are
--                        immutable; edits create a new draft version)
--   production_runs      one autonomous production (plan, storyboard, state,
--                        deliverables, lock/cancel flags)
--   production_stages    resumable stage graph with attempts, outputs, usage,
--                        cost, provider/model and timing
--   production_events    append-only structured history
--   production_assets    cross-kind asset registry referencing existing
--                        storage (assets, renders, voice) and library assets
--
-- Permissions: viewer = read · member = create/advance/approve · admin = delete.
-- The orchestrator executes under the user's session; provider calls still use
-- the API Hub and its usage ledger.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Channel profiles ──────────────────────────────────────────────────────

create table public.channel_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  name text not null check (char_length(name) between 2 and 120),
  version integer not null default 1 check (version between 1 and 100000),
  status text not null default 'draft' check (status in ('draft', 'approved')),
  content jsonb not null default '{}'::jsonb
    check (jsonb_typeof(content) = 'object' and pg_column_size(content) <= 100000),
  approved_at timestamptz,
  approved_by uuid references auth.users (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint channel_profiles_slug_version_key unique (workspace_id, slug, version),
  constraint channel_profiles_approval_check check ((status = 'approved') = (approved_at is not null))
);

create index channel_profiles_workspace_idx on public.channel_profiles (workspace_id, slug, version desc);

create trigger channel_profiles_set_updated_at
  before update on public.channel_profiles
  for each row execute function private.set_updated_at();

alter table public.channel_profiles enable row level security;

create policy "channel_profiles: members read"
  on public.channel_profiles for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "channel_profiles: members create drafts"
  on public.channel_profiles for insert to authenticated
  with check (
    private.has_workspace_role(workspace_id, 'member')
    and status = 'draft'
    and approved_at is null
  );

-- Only drafts are editable. Approving a draft is one-way: once approved the row
-- can never be updated again (brand preferences are never silently overwritten).
create policy "channel_profiles: members edit or approve drafts"
  on public.channel_profiles for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member') and status = 'draft')
  with check (
    private.has_workspace_role(workspace_id, 'member')
    and status in ('draft', 'approved')
    and ((status = 'approved') = (approved_at is not null))
  );

create policy "channel_profiles: admins delete drafts"
  on public.channel_profiles for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin') and status = 'draft');

revoke all on public.channel_profiles from anon, authenticated;
grant select, insert, update, delete on public.channel_profiles to authenticated;

-- ─── Production runs ───────────────────────────────────────────────────────

create table public.production_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  channel_profile_id uuid references public.channel_profiles (id) on delete set null,
  channel_profile_version integer,
  title text not null check (char_length(title) between 1 and 200),
  topic text not null check (char_length(topic) between 3 and 500),
  brief jsonb not null default '{}'::jsonb
    check (jsonb_typeof(brief) = 'object' and pg_column_size(brief) <= 100000),
  status text not null default 'planning'
    check (status in ('planning', 'running', 'awaiting_review', 'failed', 'canceled')),
  progress real not null default 0 check (progress between 0 and 1),
  current_stage text check (current_stage is null or char_length(current_stage) <= 80),
  plan jsonb
    check (plan is null or (jsonb_typeof(plan) = 'object' and pg_column_size(plan) <= 500000)),
  storyboard jsonb
    check (storyboard is null or (jsonb_typeof(storyboard) = 'object' and pg_column_size(storyboard) <= 500000)),
  deliverables jsonb not null default '[]'::jsonb
    check (jsonb_typeof(deliverables) = 'array' and pg_column_size(deliverables) <= 500000),
  error text check (error is null or char_length(error) <= 2000),
  cancel_requested_at timestamptz,
  locked_by text check (locked_by is null or char_length(locked_by) <= 120),
  locked_at timestamptz,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint production_runs_id_workspace_key unique (id, workspace_id)
);

create index production_runs_workspace_idx on public.production_runs (workspace_id, created_at desc);
create index production_runs_project_idx on public.production_runs (project_id);
create index production_runs_status_idx on public.production_runs (status);

create trigger production_runs_set_updated_at
  before update on public.production_runs
  for each row execute function private.set_updated_at();

alter table public.production_runs enable row level security;

create policy "production_runs: members read"
  on public.production_runs for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "production_runs: members create"
  on public.production_runs for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "production_runs: members update"
  on public.production_runs for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "production_runs: admins delete"
  on public.production_runs for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.production_runs from anon, authenticated;
grant select, insert, update, delete on public.production_runs to authenticated;

-- ─── Production stages ─────────────────────────────────────────────────────

create table public.production_stages (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  stage_key text not null check (stage_key ~ '^[a-z][a-z0-9_]{1,48}$'),
  type text not null check (type in (
    'creative_brief', 'research', 'script', 'storyboard', 'assets',
    'scene_production', 'narration', 'editing', 'render', 'quality_check', 'delivery'
  )),
  title text not null check (char_length(title) between 1 and 160),
  capability text check (capability is null or char_length(capability) <= 80),
  depends_on text[] not null default '{}',
  required boolean not null default true,
  condition jsonb check (condition is null or jsonb_typeof(condition) = 'object'),
  max_attempts integer not null default 2 check (max_attempts between 1 and 5),
  position integer not null default 0 check (position between 0 and 1000),
  status text not null default 'pending'
    check (status in ('pending', 'running', 'waiting', 'succeeded', 'failed', 'skipped', 'canceled')),
  attempt integer not null default 0 check (attempt between 0 and 1000),
  input jsonb not null default '{}'::jsonb check (jsonb_typeof(input) = 'object'),
  output jsonb check (output is null or jsonb_typeof(output) = 'object'),
  error text check (error is null or char_length(error) <= 2000),
  error_retryable boolean,
  provider text check (provider is null or char_length(provider) <= 80),
  model text check (model is null or char_length(model) <= 200),
  usage jsonb not null default '[]'::jsonb check (jsonb_typeof(usage) = 'array'),
  cost_usd numeric(14, 6) check (cost_usd is null or cost_usd >= 0),
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint production_stages_run_stage_key unique (run_id, stage_key),
  constraint production_stages_run_workspace_fkey foreign key (run_id, workspace_id)
    references public.production_runs (id, workspace_id) on delete cascade
);

create index production_stages_run_idx on public.production_stages (run_id, position, created_at);
create index production_stages_workspace_idx on public.production_stages (workspace_id);

create trigger production_stages_set_updated_at
  before update on public.production_stages
  for each row execute function private.set_updated_at();

alter table public.production_stages enable row level security;

create policy "production_stages: members read"
  on public.production_stages for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "production_stages: members create"
  on public.production_stages for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "production_stages: members update"
  on public.production_stages for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "production_stages: admins delete"
  on public.production_stages for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.production_stages from anon, authenticated;
grant select, insert, update, delete on public.production_stages to authenticated;

-- ─── Production events (append-only) ───────────────────────────────────────

create table public.production_events (
  id bigint generated always as identity primary key,
  run_id uuid not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  stage_key text check (stage_key is null or char_length(stage_key) <= 80),
  level text not null default 'info' check (level in ('info', 'warn', 'error')),
  type text not null check (char_length(type) between 1 and 80),
  message text not null check (char_length(message) between 1 and 2000),
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  constraint production_events_run_workspace_fkey foreign key (run_id, workspace_id)
    references public.production_runs (id, workspace_id) on delete cascade
);

create index production_events_run_idx on public.production_events (run_id, created_at);
create index production_events_workspace_idx on public.production_events (workspace_id, created_at desc);

alter table public.production_events enable row level security;

create policy "production_events: members read"
  on public.production_events for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "production_events: members append"
  on public.production_events for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

revoke all on public.production_events from anon, authenticated;
grant select, insert on public.production_events to authenticated;

-- ─── Production assets (unified asset references) ──────────────────────────

create table public.production_assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  run_id uuid references public.production_runs (id) on delete set null,
  kind text not null check (kind in ('image', 'video', 'audio', 'character', 'animation', 'other')),
  name text not null check (char_length(name) between 1 and 200),
  storage_bucket text check (storage_bucket is null or char_length(storage_bucket) <= 80),
  storage_path text check (storage_path is null or char_length(storage_path) <= 500),
  library_asset_id uuid references public.assets (id) on delete set null,
  mime_type text check (mime_type is null or char_length(mime_type) <= 120),
  bytes bigint check (bytes is null or bytes >= 0),
  width integer check (width is null or width >= 0),
  height integer check (height is null or height >= 0),
  duration_seconds numeric(10, 3) check (duration_seconds is null or duration_seconds >= 0),
  provenance jsonb not null default '{}'::jsonb check (jsonb_typeof(provenance) = 'object'),
  owner_id uuid references auth.users (id) on delete set null default auth.uid(),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create unique index production_assets_storage_unique
  on public.production_assets (workspace_id, storage_bucket, storage_path)
  where storage_path is not null;
create unique index production_assets_library_unique
  on public.production_assets (workspace_id, library_asset_id)
  where library_asset_id is not null;
create index production_assets_project_idx on public.production_assets (project_id, created_at desc);
create index production_assets_run_idx on public.production_assets (run_id);

alter table public.production_assets enable row level security;

create policy "production_assets: members read"
  on public.production_assets for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "production_assets: members add"
  on public.production_assets for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "production_assets: admins delete"
  on public.production_assets for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.production_assets from anon, authenticated;
grant select, insert, delete on public.production_assets to authenticated;
