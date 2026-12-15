-- ════════════════════════════════════════════════════════════════════════════
-- Wave 1.2 — AI Browser Studio
-- 1. Persistent, versioned browser-studio projects (workspace-scoped, RLS).
-- 2. Immutable project versions holding HTML/CSS/JS files, render/preview
--    linkage, diagnostics and clip evidence.
-- 3. Agent run audit/session log for Autopilot and AI edit/repair runs.
-- 4. browser_render_jobs accepts the `studio_preview` engine (PNG preview +
--    diagnostics) and the browser-renders bucket accepts image/png.
-- ════════════════════════════════════════════════════════════════════════════

-- 1. Preview engine + PNG previews ──────────────────────────────────────────
alter table public.browser_render_jobs
  drop constraint if exists browser_render_jobs_engine_check;
alter table public.browser_render_jobs
  add constraint browser_render_jobs_engine_check
  check (engine in ('browser_scene', 'hyperframes', 'studio_preview'));

update storage.buckets
   set allowed_mime_types = array['video/mp4', 'image/png']
 where id = 'browser-renders';

create index if not exists browser_render_jobs_engine_idx
  on public.browser_render_jobs (engine, status);

-- 2. Projects ────────────────────────────────────────────────────────────────
create table if not exists public.browser_studio_projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  description text not null default '',
  brief text not null default '',
  kind text not null default 'custom' check (char_length(kind) between 1 and 40),
  template_id text,
  control_mode text not null default 'ai' check (control_mode in ('ai', 'manual')),
  status text not null default 'draft' check (status in ('draft', 'ready', 'archived')),
  current_version_id uuid,
  metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists browser_studio_projects_workspace_idx
  on public.browser_studio_projects (workspace_id, updated_at desc);

drop trigger if exists browser_studio_projects_updated_at on public.browser_studio_projects;
create trigger browser_studio_projects_updated_at
  before update on public.browser_studio_projects
  for each row execute function private.set_updated_at();

-- 3. Versions (immutable snapshots) ─────────────────────────────────────────
create table if not exists public.browser_studio_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.browser_studio_projects (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  version_number integer not null check (version_number > 0),
  label text not null default '',
  source text not null default 'manual'
    check (source in ('template', 'ai', 'ai_repair', 'manual')),
  parent_version_id uuid references public.browser_studio_versions (id) on delete set null,
  title text not null default '',
  subtitle text not null default '',
  files jsonb not null check (
    jsonb_typeof(files) = 'object'
    and files ? 'html' and files ? 'css' and files ? 'js'
    and pg_column_size(files) <= 3000000
  ),
  packages jsonb not null default '[]'::jsonb
    check (jsonb_typeof(packages) = 'array' and pg_column_size(packages) <= 2000),
  data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(data) = 'object' and pg_column_size(data) <= 100000),
  width integer not null default 1920 check (width > 0 and width <= 7680),
  height integer not null default 1080 check (height > 0 and height <= 4320),
  fps numeric not null default 30 check (fps > 0 and fps <= 120),
  duration_seconds numeric not null default 6 check (duration_seconds > 0 and duration_seconds <= 600),
  frame_count integer not null default 180 check (frame_count > 0 and frame_count <= 108000),
  preview_job_id uuid references public.browser_render_jobs (id) on delete set null,
  preview_storage_path text,
  preview_status text not null default 'none'
    check (preview_status in ('none', 'queued', 'rendering', 'done', 'failed')),
  diagnostics jsonb
    check (diagnostics is null or (jsonb_typeof(diagnostics) = 'object' and pg_column_size(diagnostics) <= 200000)),
  inspected_at timestamptz,
  render_job_id uuid references public.browser_render_jobs (id) on delete set null,
  clip_storage_path text,
  clip_status text not null default 'none'
    check (clip_status in ('none', 'queued', 'rendering', 'done', 'failed')),
  clip_media_probe jsonb
    check (clip_media_probe is null or (jsonb_typeof(clip_media_probe) = 'object' and pg_column_size(clip_media_probe) <= 200000)),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (project_id, version_number)
);

create index if not exists browser_studio_versions_project_idx
  on public.browser_studio_versions (project_id, version_number desc);
create index if not exists browser_studio_versions_workspace_idx
  on public.browser_studio_versions (workspace_id, created_at desc);

-- 4. Agent runs (session/audit log) ──────────────────────────────────────────
create table if not exists public.browser_studio_agent_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.browser_studio_projects (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  version_id uuid references public.browser_studio_versions (id) on delete set null,
  mode text not null default 'generate'
    check (mode in ('generate', 'edit', 'repair', 'inspect', 'autopilot')),
  status text not null default 'running'
    check (status in ('running', 'succeeded', 'failed')),
  prompt text not null default '',
  report text not null default '',
  model text,
  provider text,
  attempts integer not null default 0 check (attempts >= 0 and attempts <= 20),
  usage jsonb not null default '[]'::jsonb
    check (jsonb_typeof(usage) = 'array' and pg_column_size(usage) <= 200000),
  cost_usd numeric,
  error text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists browser_studio_agent_runs_project_idx
  on public.browser_studio_agent_runs (project_id, created_at desc);

-- 5. Permissions / RLS ────────────────────────────────────────────────────────
alter table public.browser_studio_projects enable row level security;
alter table public.browser_studio_versions enable row level security;
alter table public.browser_studio_agent_runs enable row level security;

revoke all on public.browser_studio_projects from anon, authenticated;
revoke all on public.browser_studio_versions from anon, authenticated;
revoke all on public.browser_studio_agent_runs from anon, authenticated;
grant select, insert, update, delete on public.browser_studio_projects to authenticated;
grant select, insert, update, delete on public.browser_studio_versions to authenticated;
grant select, insert, update, delete on public.browser_studio_agent_runs to authenticated;

drop policy if exists "browser_studio_projects: members read" on public.browser_studio_projects;
drop policy if exists "browser_studio_projects: members insert" on public.browser_studio_projects;
drop policy if exists "browser_studio_projects: members update" on public.browser_studio_projects;
drop policy if exists "browser_studio_projects: members delete" on public.browser_studio_projects;
create policy "browser_studio_projects: members read"
  on public.browser_studio_projects for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "browser_studio_projects: members insert"
  on public.browser_studio_projects for insert to authenticated
  with check (private.is_workspace_member(workspace_id));
create policy "browser_studio_projects: members update"
  on public.browser_studio_projects for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));
create policy "browser_studio_projects: admins delete"
  on public.browser_studio_projects for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

drop policy if exists "browser_studio_versions: members read" on public.browser_studio_versions;
drop policy if exists "browser_studio_versions: members insert" on public.browser_studio_versions;
drop policy if exists "browser_studio_versions: members update" on public.browser_studio_versions;
drop policy if exists "browser_studio_versions: admins delete" on public.browser_studio_versions;
create policy "browser_studio_versions: members read"
  on public.browser_studio_versions for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "browser_studio_versions: members insert"
  on public.browser_studio_versions for insert to authenticated
  with check (
    private.is_workspace_member(workspace_id)
    and exists (
      select 1 from public.browser_studio_projects p
       where p.id = project_id and p.workspace_id = workspace_id
         and private.is_workspace_member(p.workspace_id)
    )
  );
create policy "browser_studio_versions: members update"
  on public.browser_studio_versions for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));
create policy "browser_studio_versions: admins delete"
  on public.browser_studio_versions for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

drop policy if exists "browser_studio_agent_runs: members read" on public.browser_studio_agent_runs;
drop policy if exists "browser_studio_agent_runs: members insert" on public.browser_studio_agent_runs;
drop policy if exists "browser_studio_agent_runs: members update" on public.browser_studio_agent_runs;
create policy "browser_studio_agent_runs: members read"
  on public.browser_studio_agent_runs for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy "browser_studio_agent_runs: members insert"
  on public.browser_studio_agent_runs for insert to authenticated
  with check (private.is_workspace_member(workspace_id));
create policy "browser_studio_agent_runs: members update"
  on public.browser_studio_agent_runs for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));
