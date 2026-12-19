-- ════════════════════════════════════════════════════════════════════════════
-- Cinetic Studio — built-in motion-design direction skill seed.
--
-- Data-only migration: adds an adapted Cinetic Studio v3 direction skill to the
-- existing Skills Registry so the AI Director can select it as creative
-- guidance for future productions. No schema changes, no code execution.
--
-- Adapted from Cinetic Studio v3 by Leonxlnx (https://github.com/Leonxlnx/cinetic,
-- commit ba59853731b5c1a8053fcdc979120f62921ce040, MIT License). The direction
-- text was translated into a structured planning skill; the Cinetic Studio
-- scripts/references are installed separately under .agents/skills/cinetic-studio
-- for coding-agent filmmaking and are not run by the web app.
-- ════════════════════════════════════════════════════════════════════════════

insert into public.skills (workspace_id, name, kind, description, content, platform, tags, source)
select
  null,
  'Cinetic Studio Direction',
  'technique',
  'Adapted Cinetic Studio v3 direction for motion-design films: start in action, one visual rule, protect the read, rhythm within each passage, score to picture and review the exported file.',
  $json$
{
  "guidance": "Cinetic Studio v3 direction (MIT): Start in action — a visible change specific to the subject in the first two seconds, readable on mute. Pick one visual rule and develop it in different ways, with one memorable transformation each side of the midpoint. Write one sentence in the viewer's language; break it where an image finishes the thought. Keep one place to read: a short centered sans-serif line with generous space and protected reading time. Let words open slots for real results and carry a highlighted span into the next graphic. Give every passage an internal rhythm — a rush, then a clean payoff; cut dead time. Earn the runtime (≈16–22s feature, 22–32s launch, 25–38s article unless fixed). Score before locking picture; align sound to image; mix near −14 LUFS and below −1 dBTP. Review the exported file muted at phone width; deliver film, source and credits.",
  "structure": [
    "Launch/ad: establish the name, purpose and reason to care early; trade the lead between expressive type, detailed interaction and distinctive transformations of the result; prove the claim with one connected example.",
    "Update/feature: open on a difference the audience can see; carry the same item through the choice, change and a second use of the result; let each important interaction alter several related parts of the picture.",
    "Visual article: pose one question, make the evidence move, change the composition when the argument changes, and return to the opening image.",
    "Walkthrough: follow one project through enough real capabilities to answer the brief; preserve sequence and state.",
    "Start from the viewer's experience, choose the few techniques that make it happen, and test the hardest join at full speed."
  ],
  "principles": [
    "One visual rule, developed in different ways, not a collection of unrelated tricks.",
    "One place to read; protect the read while the world moves around it.",
    "Depth through exact occlusion, contrasting travel, selective exposure and real detail rather than decoration.",
    "Avoid dead time, fixed headers over repeating demos, detached keys, arbitrary folding and successive zooms.",
    "Match references at normal speed; redesign before polishing when the rhythm or subject differs."
  ],
  "soundDesign": [
    "Score before locking picture; audition several cleared tracks and record rights, credits and edits.",
    "Time music, visual impulses and foley from absolute seconds or beats; give main contacts their own frequency space and leave some actions silent.",
    "Audition against one picture at matched loudness; target −15 to −14 LUFS integrated and below −1 dBTP for web."
  ],
  "reviewChecklist": [
    "Check pace on the rough cut: compare the weakest passage to the strongest at playback speed; keep intentional breathing room and tighten accidental waits.",
    "Review the delivered file: duration, decoded frame count, timestamps, color, dimensions, seeking and audio.",
    "Review muted at phone width, then with sound; inspect joins, masks, type edges and a clean stationary ending.",
    "Deliver the playable movie first, with editable source, rebuild path, credits and material limits."
  ],
  "attribution": "Adapted from Cinetic Studio v3 (https://github.com/Leonxlnx/cinetic, commit ba59853731b5c1a8053fcdc979120f62921ce040, MIT, © 2026 Leonxlnx). Structured as prompt guidance for Imagineer's AI Director; no code is executed."
}
$json$::jsonb,
  null,
  array['cinetic', 'motion', 'launch', 'pacing', 'type', 'skill'],
  'builtin'
where not exists (
  select 1 from public.skills
  where workspace_id is null
    and name = 'Cinetic Studio Direction'
    and source = 'builtin'
);
