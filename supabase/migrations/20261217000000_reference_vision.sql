-- ════════════════════════════════════════════════════════════════════════════
-- Reference videos: keyframes + vision analysis
--
-- The render worker extracts representative frames (ffmpeg) and stores their
-- storage paths; the web app sends them to a vision-capable model to learn the
-- animation language of the reference (motion, transitions, typography, pacing,
-- likely tool: code/composition vs generative video).
-- ════════════════════════════════════════════════════════════════════════════

alter table public.reference_videos
  add column if not exists keyframes jsonb
    check (keyframes is null or jsonb_typeof(keyframes) = 'array'),
  add column if not exists vision jsonb
    check (vision is null or jsonb_typeof(vision) = 'object'),
  add column if not exists vision_model text
    check (char_length(vision_model) <= 200);
