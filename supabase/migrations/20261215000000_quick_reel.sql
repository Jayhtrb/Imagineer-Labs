-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Quick Reel (one-click, fully automated reel/short)
--
-- A quick_reel row is a resumable job that strings the existing engines
-- together: AI Director (concepts → storyboard), Skill Library (creative
-- direction), Voice Engine (narration), Visual Asset Studio (scene images)
-- and the render queue. The browser advances the job one bounded step at a
-- time so no single request has to run the whole pipeline.
--
-- Permissions: viewer = read · member = create/advance · admin = delete.
-- ════════════════════════════════════════════════════════════════════════════

create type public.quick_reel_status as enum (
  'draft',
  'concepts',
  'storyboard',
  'narration',
  'images',
  'rendering',
  'ready',
  'failed'
);

create table public.quick_reels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  session_id uuid references public.director_sessions (id) on delete set null,
  composition_id uuid references public.video_compositions (id) on delete set null,
  render_job_id uuid references public.render_jobs (id) on delete set null,
  title text not null check (char_length(title) between 1 and 160),
  idea text not null check (char_length(idea) between 10 and 2000),
  platform text not null check (char_length(platform) <= 32),
  duration_seconds integer not null check (duration_seconds between 5 and 600),
  tone text check (char_length(tone) <= 80),
  audience text check (char_length(audience) <= 160),
  include_images boolean not null default true,
  use_skills boolean not null default true,
  status public.quick_reel_status not null default 'draft',
  step smallint not null default 0 check (step between 0 and 20),
  progress real not null default 0 check (progress between 0 and 1),
  error text check (char_length(error) <= 1000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index quick_reels_workspace_idx on public.quick_reels (workspace_id, created_at desc);

create trigger quick_reels_set_updated_at
  before update on public.quick_reels
  for each row execute function private.set_updated_at();

alter table public.quick_reels enable row level security;

create policy "quick_reels: members read"
  on public.quick_reels for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "quick_reels: members create"
  on public.quick_reels for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "quick_reels: members update"
  on public.quick_reels for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "quick_reels: admins delete"
  on public.quick_reels for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.quick_reels from anon, authenticated;
grant select, insert, update, delete on public.quick_reels to authenticated;
