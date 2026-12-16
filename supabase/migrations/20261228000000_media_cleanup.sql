-- ════════════════════════════════════════════════════════════════════════════
-- Media cleanup: let workspace owners/admins delete old rendered videos,
-- studio clips and preview/inspection frames to reclaim storage.
--
-- Policy-only migration: no new tables or columns. Deletion happens through
-- the member-scoped Supabase client:
--   * new DELETE policies on render_jobs / browser_render_jobs (admins only)
--   * new DELETE policies on storage.objects for the `renders` and
--     `browser-renders` buckets (workspace admins only)
-- Existing admin DELETE policies on production_assets and browser studio
-- projects/versions already cover the related rows cleaned by the service.
-- ════════════════════════════════════════════════════════════════════════════

-- The original render_jobs policies only granted SELECT to authenticated
-- (deletes were worker-only), so the new DELETE policy also needs the table
-- privilege. browser_render_jobs already grants DELETE to authenticated.
grant delete on table public.render_jobs to authenticated;

-- Render outputs (Video Core / production final MP4s, posters, subtitles)
drop policy if exists "render_jobs: admins delete" on public.render_jobs;
create policy "render_jobs: admins delete"
  on public.render_jobs for delete
  to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'::workspace_role));

-- Browser-rendered clips / preview + inspection frames (Three.js, HyperFrames, Browser Studio)
drop policy if exists "browser_render_jobs: admins delete" on public.browser_render_jobs;
create policy "browser_render_jobs: admins delete"
  on public.browser_render_jobs for delete
  to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'::workspace_role));

-- Stored render files; path prefix is the workspace id (see existing read policy).
drop policy if exists "renders: admins delete files" on storage.objects;
create policy "renders: admins delete files"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'renders'
    and private.has_workspace_role(
      private.try_uuid((storage.foldername(name))[1]),
      'admin'::workspace_role
    )
  );

drop policy if exists "browser renders: admins delete files" on storage.objects;
create policy "browser renders: admins delete files"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'browser-renders'
    and private.has_workspace_role(
      private.try_uuid((storage.foldername(name))[1]),
      'admin'::workspace_role
    )
  );
