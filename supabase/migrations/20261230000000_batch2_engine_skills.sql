-- ════════════════════════════════════════════════════════════════════════════
-- Batch 2 — built-in skills for the Rigby2D and Explainer Video engines.
--
-- Data-only migration: inserts two global (workspace_id is null) technique
-- skills into the existing Skills Registry so the AI Director can select them
-- as creative guidance. No schema changes.
-- ════════════════════════════════════════════════════════════════════════════

insert into public.skills (workspace_id, name, kind, description, content, platform, tags, source)
select
  null,
  'Explainer Video Style Direction',
  'technique',
  'Pick and direct one of the 132 Explainer Video styles (8 editorial categories) for deterministic Three.js/Canvas/WebGL scene clips.',
  $json$
{
  "guidance": "Explainer Video (doorlessai/explainer-video, MIT) supplies 132 deterministic code-drawn styles across 8 stations: product launches, viral shorts, AI/tech, documentary, finance/maps, science/3D, courses/books and creative brand. Choose the style by editorial job, not novelty: data and markets → finance/maps; science and scale → science/3D; investigations and explainers → documentary; launches and feature tours → product launch; short vertical beats → viral shorts. Prefer one coherent station for the production (or a deliberate 2-style contrast) rather than mixing every look.",
  "selection": [
    "Match the host channel and audience: a benchmark channel/handle in the style metadata indicates the visual lineage; respect it as inspiration, not impersonation.",
    "Respect the format: all styles support 16:9 and 9:16 natively via the style's isPortrait/safe layout; never crop a landscape render to vertical.",
    "Read the style's STYLE.md and tagline before selecting; choose based on subject fit, palette and motion language.",
    "Use exact style ids when assigning per-scene art direction (e.g. vox-halftone, kurzgesagt-cosmos); otherwise let the runtime pick deterministically by scene index.",
    "Every scene is a pure function of seconds; do not ask for wall-clock randomness, live network assets or interactive controls."
  ],
  "productionNotes": [
    "The current engine renders each style's curated built-in demo clip as a style library clip. For production-specific copy, author a new self-contained browser scene in that style (Browser Studio / Hermes using STYLE.md and the Explainer Video skill) rather than expecting text injection into arbitrary style code.",
    "Scenes longer than the style demo loop the demo; shorter scenes render the opening portion. Plan scene durations that let the chosen style's demo breathe.",
    "Style clips are rendered by the existing browser-renderer worker inside an isolated Chromium; narration, images, subtitles and final assembly stay in the existing production pipeline."
  ],
  "reviewChecklist": [
    "Preview the style at the target aspect in the /explainer style library before committing it to a blueprint.",
    "Check the first second reads on mute and the style's palette matches the production's art direction.",
    "Confirm the scene's visual content fits the narration beat; replace the style clip with authored content when a specific claim or number must appear on screen."
  ],
  "attribution": "Explainer Video © 2026 Crazy Mei (https://github.com/doorlessai/explainer-video, commit 47369c4ae24036b039a5edf14ee260b03a516355, MIT). Vendored runtime/templates in vendor/batch2/explainer-video; see vendor/batch2/NOTICE.md."
}
$json$::jsonb,
  null,
  array['explainer-video', 'style', 'editorial', 'browser', 'skill'],
  'builtin'
where not exists (
  select 1 from public.skills
  where workspace_id is null
    and name = 'Explainer Video Style Direction'
    and source = 'builtin'
);

insert into public.skills (workspace_id, name, kind, description, content, platform, tags, source)
select
  null,
  'Rigby2D Character Animation',
  'technique',
  'Rig, animate and export 2D skeletal characters with Rigby2D: skeleton structure, keyframe discipline, sprite-sheet/skeleton deliverables and licensing.',
  $json$
{
  "guidance": "Rigby2D (MIT OR Apache-2.0) is a 2D skeletal animation engine with a Spine-compatible data model (bones, slots, region/mesh attachments, IK/transform constraints, animations, events). Use it when a character, mascot or presenter must be rigged and animated as vectors/parts rather than drawn as a still. Author in Rigby2D's data model: a root bone, a body chain, limbs with clear pivots, and region attachments for each part; keep the mesh/vertex count modest unless deformation is essential.",
  "rigging": [
    "Bone hierarchy: parents before children (root → hip/body → chest → neck/head; arms and legs off chest/body). Length and optional length are used for pose tools and IK.",
    "Attachments: region attachments with explicit width/height and an image name in images/<name>.png; keep original artwork or generated shapes licensed for the production.",
    "Slots control draw order (back limbs before body before head); use slot colors/alpha for lighting or expression changes.",
    "Constraints: IK for reach/reach targets, transform constraints for follow-through; validate after edits.",
    "Custom characters must be original or licensed; do not use the Rigby2D demo characters (NILA/Rigbytron) in products."
  ],
  "animation": [
    "Clips are pure keyframe timelines by seconds; use 2–4 keys per channel for a loop and make the first/last poses match.",
    "Lead with the body/hip; offset head and limbs a few frames for follow-through. Keep loop lengths (e.g. 2.4s idle) consistent with the scene duration.",
    "Use set_bone_key for rotate/translate/scale/shear; add events for lip-sync/markers; batch_edit for many keys at once.",
    "Validate after edits and export at a frame rate that fits the final timeline (15 fps sprites or 29.97/30 fps production)."
  ],
  "deliverables": [
    "Sprite sheet: packed atlas PNG + JSON (or Defold frames/atlas) with frame timing for engines and compositing.",
    "Skeleton export: JSON (3.8/4.2/4.3) or binary .skel plus packed atlas images.",
    "Defold model: .rigbyskel/.atlas/images/.rigbymodel/.go for Defold projects.",
    "Artifacts are persisted to the connectors bucket and production_assets; not auto-inserted into the Video Core timeline (use the asset library)."
  ],
  "reviewChecklist": [
    "Run rigby validate; fix missing images and structural errors before exporting.",
    "Inspect the rig (bones/slots/skins) and animation durations; confirm idle/wave loops.",
    "Render a sprite sheet and check the silhouette, pivots and foot contact at the intended fps.",
    "Confirm every image and character is original or appropriately licensed before delivery."
  ],
  "attribution": "Rigby2D © 2026 jaisurya-dev-art (https://github.com/jaisurya-dev-art/rigby2d, commit d073a787bac5f4545b0e7baf3172d0ae1a1256b7, MIT OR Apache-2.0). Demo content excluded; see vendor/batch2/NOTICE.md."
}
$json$::jsonb,
  null,
  array['rigby2d', 'character', 'rigging', '2d', 'animation', 'skill'],
  'builtin'
where not exists (
  select 1 from public.skills
  where workspace_id is null
    and name = 'Rigby2D Character Animation'
    and source = 'builtin'
);
