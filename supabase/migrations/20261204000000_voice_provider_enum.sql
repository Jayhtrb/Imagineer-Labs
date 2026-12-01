-- ElevenLabs joins the API Hub providers (credentials, test, model discovery).
-- Kept in its own migration: a new enum value must be committed before use.
alter type public.ai_provider add value if not exists 'elevenlabs';
