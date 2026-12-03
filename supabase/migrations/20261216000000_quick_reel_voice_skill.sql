-- ════════════════════════════════════════════════════════════════════════════
-- Quick Reel: chosen narrator voice + creative skill
--
-- Stores the ElevenLabs (or other) voice the user picked for the reel, and the
-- Skill Library entry that should steer the script. Both are optional: when
-- absent the pipeline picks a sensible default voice and uses all skills.
-- ════════════════════════════════════════════════════════════════════════════

alter table public.quick_reels
  add column if not exists voice_connection_id uuid
    references public.api_credentials (id) on delete set null,
  add column if not exists voice_id text check (char_length(voice_id) <= 200),
  add column if not exists voice_name text check (char_length(voice_name) <= 200),
  add column if not exists voice_model text check (char_length(voice_model) <= 100),
  add column if not exists skill_id uuid references public.skills (id) on delete set null;
