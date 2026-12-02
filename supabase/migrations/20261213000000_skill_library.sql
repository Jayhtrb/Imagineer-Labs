-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Skill Library & Virality Lab (Phase 7)
--
-- skills            reusable creative skills, production templates and content
--                    frameworks. `workspace_id null` = built-in template shared
--                    with every workspace (read-only); workspace-scoped rows are
--                    member-owned.
-- virality_reviews  Virality Lab: an explicit user-submitted hook/script/
--                    storyboard is scored and critiqued by a model through the
--                    API Hub, producing 0-100 scores and actionable feedback.
--
-- Permissions: viewer = read · member = create/run · admin = delete.
-- Generation is always user-initiated (the "Run review" action).
-- ════════════════════════════════════════════════════════════════════════════

create type public.skill_kind as enum ('hook', 'template', 'framework', 'technique');
create type public.skill_source as enum ('builtin', 'user', 'analysis');
create type public.virality_target as enum ('hook', 'script', 'storyboard');
create type public.virality_status as enum ('queued', 'completed', 'failed');

create table public.skills (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  kind public.skill_kind not null,
  description text check (char_length(description) <= 2000),
  content jsonb not null check (jsonb_typeof(content) = 'object' and pg_column_size(content) <= 200000),
  platform text check (
    platform is null or platform in
      ('youtube', 'youtube_shorts', 'tiktok', 'instagram_reels', 'instagram_feed', 'linkedin', 'x', 'custom')
  ),
  tags text[] not null default '{}',
  source public.skill_source not null default 'user',
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index skills_workspace_idx on public.skills (workspace_id, created_at desc);
create index skills_kind_idx on public.skills (kind);

create trigger skills_set_updated_at
  before update on public.skills
  for each row execute function private.set_updated_at();

create table public.virality_reviews (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  target_type public.virality_target not null,
  content jsonb not null check (jsonb_typeof(content) = 'object' and pg_column_size(content) <= 2000000),
  platform text,
  status public.virality_status not null default 'queued',
  scores jsonb check (scores is null or jsonb_typeof(scores) = 'object'),
  feedback jsonb check (feedback is null or jsonb_typeof(feedback) = 'object'),
  model text check (char_length(model) <= 200),
  error text check (char_length(error) <= 1000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index virality_reviews_workspace_idx on public.virality_reviews (workspace_id, created_at desc);

create trigger virality_reviews_set_updated_at
  before update on public.virality_reviews
  for each row execute function private.set_updated_at();

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.skills enable row level security;
alter table public.virality_reviews enable row level security;

-- Built-in skills (workspace_id null) are visible to every signed-in user.
create policy "skills: read builtin or member"
  on public.skills for select to authenticated
  using (workspace_id is null or private.is_workspace_member(workspace_id));

create policy "skills: members create own"
  on public.skills for insert to authenticated
  with check (
    workspace_id is not null and private.has_workspace_role(workspace_id, 'member')
  );

create policy "skills: members update own"
  on public.skills for update to authenticated
  using (workspace_id is not null and private.has_workspace_role(workspace_id, 'member'))
  with check (workspace_id is not null and private.has_workspace_role(workspace_id, 'member'));

create policy "skills: admins delete own"
  on public.skills for delete to authenticated
  using (workspace_id is not null and private.has_workspace_role(workspace_id, 'admin'));

create policy "virality_reviews: members read"
  on public.virality_reviews for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "virality_reviews: members create"
  on public.virality_reviews for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "virality_reviews: members update"
  on public.virality_reviews for update to authenticated
  using (private.has_workspace_role(workspace_id, 'member'))
  with check (private.has_workspace_role(workspace_id, 'member'));

create policy "virality_reviews: admins delete"
  on public.virality_reviews for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.skills, public.virality_reviews from anon, authenticated;
grant select on public.skills to authenticated;
grant insert, update, delete on public.skills to authenticated;
grant select, insert, update, delete on public.virality_reviews to authenticated;

-- ─── Built-in starter library (shared across workspaces) ────────────────────
insert into public.skills (workspace_id, name, kind, description, content, platform, tags, source)
values
  (null, 'First 3 Seconds Hook', 'hook', 'A reusable opening-hook pattern with the question, bold-claim and payoff beats.', '{"beats": [{"beat": "question", "guidance": "Open with a question the viewer instantly recognizes as their own problem."}, {"beat": "bold_claim", "guidance": "Promise a specific, concrete outcome inside this video."}, {"beat": "payoff", "guidance": "Delay the answer just enough to earn the first re-watch."}], "durationSeconds": 3}', 'youtube_shorts', array['hook', 'retention'], 'builtin'),
  (null, 'Problem-Agitate-Solve', 'framework', 'A three-act content framework for explainer and how-to videos.', '{"acts": [{"act": "Problem", "guidance": "Name the pain in the viewer''s words."}, {"act": "Agitate", "guidance": "Show the cost of not solving it."}, {"act": "Solve", "guidance": "Deliver one clear, repeatable solution."}]}', 'youtube', array['framework', 'structure'], 'builtin'),
  (null, 'Fast-Cut Storyboard Template', 'template', 'A production template for high-energy short-form pacing.', '{"targetPacing": "fast", "sceneCount": 6, "sceneSeconds": [2, 2, 3, 2, 3, 2], "transition": "hard_cut", "visualGuidance": "One dominant subject per scene; text large and centered in the safe area."}', 'tiktok', array['template', 'pacing'], 'builtin'),
  (null, 'Retention Loop Technique', 'technique', 'Technique for carrying retention across scene boundaries.', '{"steps": [{"step": "tease", "guidance": "End each scene on a partial reveal or unanswered question."}, {"step": "bridge", "guidance": "Carry the open loop into the next scene''s first line."}, {"step": "close", "guidance": "Close older loops only after opening a newer one."}]}', null, array['technique', 'retention'], 'builtin')
on conflict do nothing;
