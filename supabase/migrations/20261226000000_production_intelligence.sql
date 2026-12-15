-- Wave 1.3 — Production Intelligence, Creative Quality & Autopilot Reliability
--
-- 1. The isolated browser renderer gains `studio_inspect`: a multi-frame,
--    scene-aware inspection engine for Browser Studio (opening, early,
--    midpoint, late, closing frames + text/overflow/motion/defect diagnostics,
--    with every sampled PNG stored in `browser-renders`).
-- 2. No new tables are required:
--    - narration/subtitle timing reconciliation lives in the composition spec
--    - the timing report lives in the storyboard JSON and narration stage output
--    - final-video audio/visual integrity findings live in render_jobs.media_probe
--      (`audioIntegrity`, `visualIntegrity`), read and enforced by qa.verify.

alter table public.browser_render_jobs
  drop constraint if exists browser_render_jobs_engine_check;

alter table public.browser_render_jobs
  add constraint browser_render_jobs_engine_check
  check (engine in ('browser_scene', 'hyperframes', 'studio_preview', 'studio_inspect'));

comment on column public.render_jobs.media_probe is
  'ffprobe output plus Wave 1.3 audioIntegrity (continuity/coverage/truncation/balance) and visualIntegrity (multi-frame progression/blank/frozen) findings.';
