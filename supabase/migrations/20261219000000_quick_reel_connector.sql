-- ════════════════════════════════════════════════════════════════════════════
-- Quick Reel: connector-backed scene visuals
--
-- A reel may name an MCP connector + tool that produces each scene's visual.
-- The web app enqueues one call per scene (through connector_jobs), waits for
-- the worker, imports the resulting image into the asset library and inserts it
-- into the scene, then proceeds to the normal render. The Director still owns
-- script/storyboard; the connector is the visual engine for the plan.
-- ════════════════════════════════════════════════════════════════════════════

-- The pipeline pauses in a new `connector` stage while the worker runs the tool.
alter type public.quick_reel_status add value if not exists 'connector';

alter table public.quick_reels
  add column if not exists connector_id uuid
    references public.connectors (id) on delete set null,
  add column if not exists connector_tool text
    check (char_length(connector_tool) <= 200),
  add column if not exists connector_args jsonb
    check (connector_args is null or jsonb_typeof(connector_args) = 'object'),
  add column if not exists pending_connector_job_id uuid
    references public.connector_jobs (id) on delete set null,
  add column if not exists pending_connector_scene_id text
    check (char_length(pending_connector_scene_id) <= 64);
