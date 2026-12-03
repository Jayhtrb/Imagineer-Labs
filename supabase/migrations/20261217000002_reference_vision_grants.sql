-- The vision pass runs under the user's session, so members need write access
-- to the vision columns (the worker writes keyframes with the service role).
grant update (vision, vision_model) on public.reference_videos to authenticated;
