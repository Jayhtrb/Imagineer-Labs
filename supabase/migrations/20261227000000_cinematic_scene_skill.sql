-- ════════════════════════════════════════════════════════════════════════════
-- Wave 1.5 — Cinematic Scene Studio: built-in direction skill seed.
--
-- Data-only migration: adds the adapted cinematic-direction skill to the
-- existing Skills Registry so the Cinematic Scene Studio planner applies the
-- same guidance shown in the Skill Library. No schema changes.
--
-- Adapted from "threejs-cinematic-skill-for-agents" by Michael Heina
-- (https://github.com/michaelheina/threejs-cinematic-skill-for-agents,
-- commit 97cabb3a2703d4793ac7ae94aba950fd8318267a, MIT License). The techniques
-- were translated into a structured scene-planning skill for Imagineer's
-- deterministic Three.js cinematic runtime; no third-party code is copied.
-- ════════════════════════════════════════════════════════════════════════════

insert into public.skills (workspace_id, name, kind, description, content, platform, tags, source)
select
  null,
  'Cinematic Scene Studio Direction',
  'technique',
  'Adapted cinematic direction skill for Imagineer''s Three.js Cinematic Scene Studio: shot language, camera movement, atmosphere, film finish and title treatment for short real-time 3D scenes.',
  jsonb_build_object(
    'guidance', concat_ws(E'\n',
      'Design each scene as a short, wordless filmic moment rendered by the deterministic Three.js cinematic engine. Awe comes from scale, restraint and one clear visual subject — not from clutter.',
      'Pick the reusable world (template) that can honour the reference image or idea: cloud-sea for night stations above a cloud sea; golden-plains for golden-hour ridges, towers and open landscapes; neon-horizon for dusk skylines, neon avenues and portals; aurora-peaks for aurora, snow ridges, a still lake and a glowing beacon.',
      'Camera language: shot 1 establishes the world with a slower move (push-in, crane-up, orbit or drone-forward). Every later shot must change the shot size and move differently from the shot before it — a wide-to-wide cut from the same side reads as a jump. Use fade-through-black at the start and end; use hard cuts only for a deliberate match or rhythm change. Total duration and shot count are fixed by the producer; shot durations are whole seconds and sum exactly.',
      'Camera presets are validated moves, not free code. Keep move intensity deliberate (0.7–1.2 for an elegant establishing move; up to 1.5 only for a dramatic drone or orbit). Use keyframes only when a preset cannot express the move, and keep the path smooth: position and lookAt are continuous, starting at at:0 and ending at at:1.',
      'Lighting and atmosphere: choose a mood and accent that fit the world and reference. Keep the subject readable against the sky; avoid crushing blacks. Raise haze and god rays for depth, use cloud density to shape the horizon, and keep film grain modest. The film finish (bloom, slight halation, grain, vignette) should support the image, not call attention to itself.',
      'Title treatment: one short evocative title (2–7 words), an optional single cinematic subtitle line, and a quiet overline. The title fades in over the opening second, holds, and leaves before the scene ends. No quotes, markdown, emoji or extra on-screen text.',
      'Reference images are evidence, not decoration: analyse what is actually visible (environment, subject, objects, lighting, palette, composition, lens feel) and ground the template, palette and camera choice in that analysis. Never invent details that are not present.'
    ),
    'principles', jsonb_build_array(
      'One clear subject and one emotional idea per shot',
      'Wide establishing move → closer, different move → finale; every cut changes shot size',
      'Depth through haze, god rays and layered atmosphere rather than clutter',
      'Readable subject, controlled highlights, restrained film grain',
      'Title overlay is part of the edit: fade in, hold, fade out before the last shot ends'
    ),
    'shotRules', jsonb_build_array(
      'Exactly the requested number of shots; integer durations sum exactly to the requested total',
      'Each shot 2–10 seconds; first shot establishes, last shot resolves',
      'Fade in on the first shot, fade out on the last; fade-through-black between shots unless a hard cut is deliberate',
      'Never repeat the same camera preset back-to-back unless it is an intentional match cut'
    ),
    'atmosphere', jsonb_build_array(
      'Volumetric cloud sea: accumulate soft cloud density through a single cloud slab and blend to the horizon',
      'God rays: screen-space radial samples from the projected sun/moon, tinted by the accent light',
      'Film finish: exposure/contrast/saturation grade, bloom, halation, vignette and animated grain',
      'Particles: slow drifting dust/motes that sell scale; keep them subtle'
    ),
    'attribution', 'Adapted from threejs-cinematic-skill-for-agents by Michael Heina (MIT), commit 97cabb3a2703d4793ac7ae94aba950fd8318267a. Translated into a structured scene-planning skill and original runtime code for Imagineer Labs.'
  ),
  null,
  array['cinematic', 'threejs', 'camera', 'lighting', 'film', 'skill'],
  'builtin'
where not exists (
  select 1 from public.skills
  where workspace_id is null
    and name = 'Cinematic Scene Studio Direction'
    and source = 'builtin'
);
