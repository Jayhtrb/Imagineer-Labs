# Skill Library & Virality Lab

Phase 7 adds two features under the AI Director umbrella: a **Skill Library** of reusable
creative skills, and a **Virality Lab** that scores a hook, script or storyboard before you
produce it.

- **Skill Library** (`/skills`) — curated hooks, templates, frameworks and techniques. Built-in
  skills are shared read-only; each workspace can add, edit and delete its own.
- **Virality Lab** (`/virality`) — paste a hook, script or storyboard and press **Run review**.
  A model scores it 0–100 across five dimensions and returns specific, ranked fixes.

Both are backed by the `skills` and `virality_reviews` tables (migration
`20261213000000_skill_library.sql`) and reuse the API Hub model chain with the offline mock as a
fallback slot.

## Skills

A skill is a small, reusable piece of creative guidance:

| Field      | Meaning                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `name`     | 1–160 chars.                                                                                                     |
| `kind`     | `hook` · `template` · `framework` · `technique`.                                                                 |
| `content`  | Any JSON **object** (the seeds use `beats`, `acts`, `templates`, `steps`).                                       |
| `platform` | Optional: `youtube`, `youtube_shorts`, `tiktok`, `instagram_reels`, `instagram_feed`, `linkedin`, `x`, `custom`. |
| `tags`     | Optional string array (e.g. `["hook", "retention"]`).                                                            |
| `source`   | `builtin` (seeded) · `user` (workspace-created) · `analysis` (reserved for future guidance imports).             |

### Built-in vs workspace

- `workspace_id IS NULL` → a **built-in** skill shared with every workspace. Built-in rows are
  seeded in the migration and are read-only for everyone.
- `workspace_id` set → a **workspace** skill owned by one tenant.

The page groups the two and lets members filter by kind. Content is rendered generically from the
JSON object (no per-kind rendering), so new skill shapes work without UI changes.

The service exports `createSkill(db, workspaceId, input)` with an optional `source` parameter so
the Lead can later wire "save analysis guidance as a skill" (`source: "analysis"`).

## Virality Lab

`runReview(db, workspaceId, input, deps)` is the single generation entry point:

1. Insert a `virality_reviews` row with `status = 'queued'`.
2. Resolve the model chain via `buildModelChain(...)` (workspace settings → every usable API Hub
   LLM → the offline mock in development).
3. `runStructured(...)` with `schema: viralityOutputSchema` — JSON extraction, validation, one
   repair round, then provider fallback.
4. Update the row with `scores`, `feedback`, `model` and `status = 'completed'`, and return
   `{ id, model }`.
5. On failure, mark the row `failed` with a safe message and rethrow a typed `SkillsError`.

The model returns:

```
scores: {
  hookStrength, retention, clarity, platformFit, overall   // 0–100
}
feedback: {
  strengths: string[], weaknesses: string[], suggestions: string[],
  improvedVersion?: string, headline: string
}
```

`overall` is the headline number shown in the UI. Platform-specific guidance (hook window,
pacing, retention, CTA) is injected from `buildViralityPrompt`.

### User-initiated generation

There is no background job or automatic scoring. The only way to run a model is the **Run
review** server action, which re-authenticates, takes the workspace from the server-side session,
and records usage per attempt through the API Hub. Server components only ever _read_ completed
reviews.

## Package layout

- `packages/skills` (`@imagineer/skills`) — platform-agnostic schemas, prompts and the
  `MockSkillsLLM`. No server-only code, no database types.
- `apps/web/src/lib/skills/service.ts` — server-only data layer (`DB`, `SkillsError`,
  `listSkills`, `createSkill`, `updateSkill`, `deleteSkill`, `listReviews`, `loadReview`,
  `runReview`, `deleteReview`).
- `apps/web/src/lib/skills/schemas.ts` — server-action input schemas and label maps.
- `apps/web/src/app/(app)/skills/**` and `apps/web/src/app/(app)/virality/**` — the two pages.

## Row-level security

```
skills
  select  : workspace_id IS NULL (built-in) OR is_workspace_member(workspace_id)
  insert  : workspace_id set AND has_workspace_role(workspace_id, 'member')
  update  : workspace_id set AND has_workspace_role(workspace_id, 'member')
  delete  : workspace_id set AND has_workspace_role(workspace_id, 'admin')

virality_reviews
  select  : is_workspace_member(workspace_id)
  insert  : has_workspace_role(workspace_id, 'member')
  update  : has_workspace_role(workspace_id, 'member')
  delete  : has_workspace_role(workspace_id, 'admin')
```

- **Built-in skills** are readable by any signed-in user and never editable.
- **Workspace skills** are readable by every workspace member (including viewers), editable by
  members and above, and deletable by admins/owners.
- **Reviews** are fully tenant-scoped: members create/read/update, admins delete. Non-members see
  nothing; anonymous users have no grants at all.
- RLS is the authorization boundary; the server actions re-check roles only for a friendly
  message. The service layer never leaks internals (`fromDbError` maps Postgres codes to safe
  `SkillsError` messages).

See `supabase/rls-tests/skills_rls.sql` for the executable assertions.
