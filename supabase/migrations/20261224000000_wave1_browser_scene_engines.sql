-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Capability Expansion Wave 1
--
-- 1. browser_render_jobs becomes a production scene-render queue:
--    engine ('browser_scene' | 'hyperframes'), production run/stage linkage,
--    progress/heartbeat and a validated media probe.
-- 2. render_jobs can carry a mixed-assembly manifest so the render worker can
--    replace scene slots with validated browser-rendered clips while keeping
--    the existing composition render's audio and subtitles.
-- ════════════════════════════════════════════════════════════════════════════

alter table public.browser_render_jobs
  add column if not exists engine text not null default 'browser_scene'
    check (engine in ('browser_scene', 'hyperframes')),
  add column if not exists production_run_id uuid references public.production_runs (id) on delete set null,
  add column if not exists production_stage_id uuid references public.production_stages (id) on delete set null,
  add column if not exists progress real not null default 0 check (progress between 0 and 1),
  add column if not exists heartbeat_at timestamptz,
  add column if not exists media_probe jsonb check (media_probe is null or jsonb_typeof(media_probe) = 'object');

create index if not exists browser_render_jobs_run_idx
  on public.browser_render_jobs (production_run_id);
create index if not exists browser_render_jobs_stage_idx
  on public.browser_render_jobs (production_stage_id);

alter table public.render_jobs
  add column if not exists assembly jsonb
    check (assembly is null or (jsonb_typeof(assembly) = 'object' and pg_column_size(assembly) <= 200000));

-- Mixed render: identical to request_render_job but carries the scene-clip
-- assembly manifest. Members may request; the render worker consumes it.
create or replace function public.request_mixed_render_job(
  p_composition_id uuid,
  p_assembly jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.video_compositions;
  active integer;
  job_id uuid;
begin
  select * into c from public.video_compositions where id = p_composition_id;
  if c.id is null then
    raise exception 'Composition not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(c.workspace_id, 'member');
  if p_assembly is null or jsonb_typeof(p_assembly) <> 'object' then
    raise exception 'Assembly manifest must be a JSON object' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(c.workspace_id::text, 42));
  select count(*) into active from public.render_jobs
   where workspace_id = c.workspace_id and status in ('queued', 'rendering');
  if active >= private.max_active_render_jobs() then
    raise exception 'Too many renders in progress for this workspace' using errcode = '54000';
  end if;

  insert into public.render_jobs
    (workspace_id, composition_id, composition_name, spec, width, height, fps, duration_in_frames, requested_by, assembly)
  values
    (c.workspace_id, c.id, c.name, c.spec, c.width, c.height, c.fps, c.duration_in_frames, (select auth.uid()), p_assembly)
  returning id into job_id;
  return job_id;
end;
$$;

revoke all on function public.request_mixed_render_job(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.request_mixed_render_job(uuid, jsonb) to authenticated;
