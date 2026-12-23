> **Wave 1 update:** the capability catalogue and AI Director now also support four browser scene engines (`huashu.motion`, `papercraft.scene`, `lineart.animation`, `hyperframes.render`) with `scene_production` stages and mixed render assembly. See [WAVE1_CAPABILITY_EXPANSION.md](WAVE1_CAPABILITY_EXPANSION.md).

# Intent → Capability Intelligence (P1)

P1 extends the P0 Production Intelligence Foundation. P0 answered _how a production runs_ (persisted stage graph, capability registry, AI Director plan, resumable autopilot, AWAITING REVIEW). P1 answers _what the intent actually needs before anything runs_: a live unified capability catalogue, a static evaluation gate for untrusted external capabilities, an AI-Director-driven intent analysis, and a validated, persisted **Production Blueprint** that the existing P0 orchestrator can execute.

No P0 tables or APIs were rebuilt. Blueprints reuse the P0 stage vocabulary, stage-plan validation, capability registry, AI Director (API Hub models), Skill Library, Visual Asset Studio, Voice Engine, Video Core and the render queue.

## What was added

### 1. Unified live capability catalogue

`apps/web/src/lib/production/catalogue.ts` builds one catalogue from real sources on every read:

| Type              | Source                                                                                                                                                                                                                                                                              | Availability                                                                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine` / `tool` | P0 capability registry (`buildProductionRegistry().discover()`) + native editing tools `motion.2d`, `diagram.builder` + registered unavailable tools (`video.generate`, `render.browser`, `character.animate`, `diagram.generate`, `research.web`, `visual.analyze`, `audio.music`) | live runtime check                                                                                                                                          |
| `skill`           | Skill Library (`listSkills`): 4 built-in skills + workspace skills                                                                                                                                                                                                                  | built-in = trusted; non-builtin = **only selectable after an approved evaluation**                                                                          |
| `model`           | API Hub: healthy chat connections' default text models, live image models (Visual Asset Studio), healthy voice connections' default models                                                                                                                                          | live connection health                                                                                                                                      |
| `integration`     | MCP connectors (`listConnectors`) — one entry per discovered tool                                                                                                                                                                                                                   | never available unless evaluated/approved **and** wired (MCP invocation is not an orchestrator stage yet; entries stay unavailable with an explicit reason) |
| `workflow`        | `workflow.native-production` (available, P0 orchestrator) plus real but unavailable workflows: `workflow.explainer-studio`, `workflow.cinematic-studio`, `workflow.quick-reel`                                                                                                      | runtime / explicit reason                                                                                                                                   |

Every entry carries the P1 metadata contract (`packages/production/src/catalogue.ts`): id, type, kind, name, purpose, description, inputs, outputs, dependencies, compatibility, availability (with reason/providers/source), licensing (with `requiresReview`), hosting requirement, pricing (status/unit/rates/notes), alternatives and non-executable metadata.

Pricing honesty: model pricing is read from `api_model_pricing` via the existing `findPrice`. That table is currently empty, so model pricing entries are `unpriced` and cost totals stay `null`. No price is ever hard-coded or guessed.

### 2. Capability evaluation gate

`packages/production/src/evaluation.ts` (pure) + `apps/web/src/lib/production/evaluations.ts` (persistence) assess external capabilities **statically** — no process spawn, no package download, no URL fetch, no code import:

- **MCP connectors** (`evaluateConnector`): transport compatibility, tool discovery, status; security checks for shell interpreters, shell metacharacters in command/args, hardcoded secrets in env/headers/args, data:/javascript: URIs, untrusted output handling; licensing is unknown until a human confirms; operational checks for `${ENV:NAME}` variables and worker availability. A stdio connector runs external code on the worker and is high risk — the evaluator recommends **pending review**, never approval. Blocking findings (e.g. shell, hardcoded secret, no tools, error state) recommend rejection.
- **Non-builtin skills** (`evaluateSkill`): kind/content/size compatibility, prompt-injection language, executable-looking fields, external URLs, licensing/rights warnings and prompt-only execution semantics.

Persistence: `capability_evaluations` (workspace-scoped, unique target key) with `pending | approved | rejected`. The evaluator only inserts/refreshes `pending` findings and never overwrites a human `approved`/`rejected` decision. Approval is an explicit action: admins for connectors (external integrations), members for workspace/derived skills. RLS enforces it as well (`capability_evaluations: admins or skill members review`). Unapproved external entries remain `unavailable` in the catalogue and cannot be selected by the Director.

### 3. Intent analysis → Production Blueprint

`apps/web/src/lib/production/blueprints.ts`:

1. Loads the live catalogue and resolves the approved channel profile / target format.
2. Calls the AI Director through the existing `completeStructured` (API Hub, usage + cost recorded) with the full catalogue, the intent, format and channel profile. The Director returns:
   - `requestedCapabilities` — what the production genuinely needs (including unavailable ids when the intent needs them),
   - `skillIds` — 0–3 Skill Library skills,
   - `models` — bindings for roles `planning`, `image`, `voice`,
   - `workflowId`, `sceneCount`, `creativeDirection` (`visualMode`, `motionProfile`, `layout`, `narrationMode`, `styleNotes`),
   - `unavailableAssessment` — an explicit needed/not-needed review of **every** unavailable catalogue entry.
3. `resolveBlueprint` (pure, `packages/production/src/blueprint.ts`) enforces the invariants:
   - an executable native pipeline is always selected; unavailable core engines fail with a clear error;
   - unavailable capabilities are **never selected**; they become `missingRequirements` with `alternatives` and `selected` flags;
   - available alternatives (and their dependencies) are selected, dependencies are closed, model bindings resolved (fallback to an available model when a requested one is unavailable, with the gap recorded);
   - completeness dependencies for an executable production: narration mode → `audio.narration`; hero layout → `image.generate` (when available); kinetic/cinematic motion profile → `motion.2d`; these are recorded in notes (`Completeness: …`);
   - a dependency-ordered `stagePlan` using the P0 stage vocabulary, with execution inputs: `editing.input` (`motionProfile`, `layout`, `narrationMode`), `assets.input` (`provider`, `model`, `connectionId`), `narration.input` (`connectionId`, `provider`, `modelId`, `role`);
   - a cost estimate (`estimateBlueprintCost`) computed **only** from configured prices, with disclosed quantity heuristics and `totalUsd = null` whenever any line is unpriced;
   - unknown capability ids are recorded as `unsupportedRequests` (never fabricated as available).
4. `validateBlueprint` re-checks structural invariants and the blueprint is persisted in `production_blueprints` (intent, format, blueprint JSON, status `planned | used | archived`, optional `production_run_id`).

### 4. P0 execution integration

- `startProduction` accepts `blueprintId`. Before planning it re-validates the blueprint and **re-checks live availability** of every selected capability and stage capability; if anything changed it refuses with a clear message rather than executing a stale plan.
- `planProduction` accepts the blueprint context: the storyboard is written with the selected skills, creative direction, gaps and model bindings; the stage plan is fixed to the blueprint's plan; the planning LLM call prefers the blueprint's planning model; storyboard shots may carry `diagram` steps.
- The narration capability honors the blueprint's connection/model/role (`voiceover` or `dialogue`); the image capability honors the bound image provider/model/connection.
- `composition.assemble` (existing Video Core editing stage) honors `motionProfile` (minimal / kinetic / cinematic presets) and `layout = diagram`: diagram scenes render native numbered step boxes, connectors and labels with Video Core shape/text layers from `shot.diagram` (no text-in-image generation). Scenes without diagram data fall back to the standard headline layout and the Director notes record that.
- Starting from a blueprint marks it `used` and links the production run. The blueprint detail page exposes **Create production from this blueprint**; the normal P0 autopilot then runs it.

### 5. UI

- `/blueprints` — new blueprint form (intent, channel profile, platform, aspect, duration), list with status / stage & tool counts / gaps / cost.
- `/blueprints/[blueprintId]` — full inspectable blueprint: intent & direction, selected capabilities grouped by type with role, availability, licensing, hosting and pricing metadata; gaps with alternatives (selected flagged); workflow & stage plan with inputs; model bindings; cost estimate with lines, assumptions and unpriced count; planner notes / unsupported requests; actions (create production, open production run, archive).
- `/capabilities` — catalogue counts, live entries grouped by type with availability/purpose/licensing/hosting/pricing/alternatives/dependencies, and the external evaluation queue (run static evaluation, inspect findings by compatibility/security/licensing/operations, approve/reject with role rules).
- Navigation: Production section now has Productions, Blueprints, Capabilities, Channels. Both new routes are protected and covered by the navigation tests.

### 6. Database

Migration `supabase/migrations/20261221000000_capability_intelligence.sql` (applied to the hosted project):

- `production_blueprints` — planned/used/archived blueprints, intent, format, blueprint JSON, run link; member read/create/use, admin delete; `updated_at` trigger.
- `capability_evaluations` — pending/approved/rejected evaluations with risk, findings, recommendation, reviewer; member read/create pending; admin or skill-member review; updated_at trigger.
- `apps/web/src/lib/supabase/database.types.ts` updated by hand for both tables.

## Tests

- `@imagineer/production`: **46 tests** (6 files): original P0 engine/capability tests plus catalogue/blueprint validation, cost estimation (configured prices + unpriced totals), connector/skill evaluation and the five-intent blueprint resolver (distinct selections, gaps + alternatives, dependency/completeness rules, unavailable model fallback, core-engine refusal, cost math).
- `@imagineer/web`: **186 tests** (24 files) still pass; navigation/config tests updated for the new protected routes. Lint and typecheck clean; production build passes.

## Live demo (real workspace, real API Hub)

Script: `apps/web/scripts/capability-blueprint-demo.ts` (run from `apps/web` with `NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/capability-blueprint-demo.ts`). It signs in to the hosted workspace, runs the static evaluator (records pending evaluations only), loads the live catalogue (50 entries: engine 10, tool 11, skill 5, model 20, integration 0, workflow 4; 38 available / 12 unavailable), plans five blueprints and (unless `SKIP_PRODUCTION=1`) creates one P0 production from the diagram blueprint and advances one bounded autopilot batch.

Latest planning run (2026-12-14, director planning model `gpt-4.1-mini`; full JSON in `/tmp/capability-blueprints-1797259775327.json`):

| Intent                                       | Blueprint                              | Selected non-core tools                                                                  | Skills                                                 | Models (planning / image / voice)                                  | Gaps identified (selected alternative)                                                                           |
| -------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| 2D animated explainer (9:16, 45s)            | `6cf3bd47-e74b-49ce-9047-60a5d0fea86d` | `image.generate`, `audio.narration`, `motion.2d`                                         | Fast-Cut Storyboard Template, Retention Loop Technique | claude-haiku-4-5 / gemini-3.1-flash-image / eleven_multilingual_v2 | none (kinetic 2D hero pipeline available)                                                                        |
| Cinematic 3D documentary (16:9, 90s)         | `a07e32ca-663f-4200-84ff-f668efa576d4` | `image.generate`, `audio.narration`, `motion.2d`                                         | Problem-Agitate-Solve                                  | claude-haiku-4-5 / gemini-3-pro-image / eleven_multilingual_v2     | `render.browser` → `motion.2d` selected; `research.web` (no alternative); `audio.music` (no alternative)         |
| Character-driven story (16:9, 60s, dialogue) | `956adb0c-343a-4f66-a73e-30718016c1ac` | `image.generate`, `audio.narration`, `motion.2d`, `asset.discover`                       | Problem-Agitate-Solve                                  | claude-haiku-4-5 / gemini-3-pro-image / eleven_multilingual_v2     | `character.animate` → `image.generate` + `audio.narration` selected; `animation.generate` → `motion.2d` selected |
| Diagram-heavy educational (16:9, 60s)        | `637d222f-66f0-4afd-8131-0837972193fe` | `diagram.builder`, `audio.narration`, `motion.2d` (no `image.generate`, no assets stage) | Problem-Agitate-Solve, Retention Loop Technique        | claude-haiku-4-5 / — / eleven_multilingual_v2                      | `diagram.generate` → native `diagram.builder` selected; layout `diagram`                                         |
| Voiceover-driven movie review (16:9, 75s)    | `396b0b74-23c2-46a0-a023-335b950cd76b` | `image.generate`, `audio.narration`, `motion.2d`                                         | Problem-Agitate-Solve                                  | claude-haiku-4-5 / gemini-3.1-flash-image / eleven_multilingual_v2 | `research.web` (no alternative)                                                                                  |

Result: **5/5 distinct selected-capability id sets** and **5/5 distinct intent profiles** (tools + skills + models + gaps + direction), all validated against the live catalogue. Stage plans differ by intent (assets/narration presence, layout, motion, narration role): diagram-heavy has no assets stage and an `editing.input.layout = "diagram"`; character story uses `narrationRole = "dialogue"`; motion profile is kinetic/cinematic per intent.

Cost honesty in all five: `api_model_pricing` is empty, so every blueprint's `estimatedCost.totalUsd` is `null`; each blueprint reports the unpriced line count (2–3), the known subtotal ($0) and the disclosed quantity heuristics. Planning usage tokens are recorded from the real model call; planning cost is also unpriced.

Static evaluation recorded 1 pending evaluation: the workspace `analysis` skill “Absorbed: Quick Reel sample” (risk medium, licensing warning, prompt-only). It stays unavailable for blueprint selection until a human approves it; built-in skills are used. No connectors are registered in this workspace (integration count 0); the evaluator and UI handle connectors when an admin registers one, and connectors remain unavailable to the orchestrator even after approval because MCP invocation is not yet a production stage.

Execution integration demo: production `82311657-1e64-41ed-9969-245803425fc8` was created from blueprint `637d222f-66f0-4afd-8131-0837972193fe`; persisted stages are `creative_brief → script → storyboard → editing → narration → render → quality_check → delivery` (no assets; narration bound to the ElevenLabs connection/model from the blueprint; editing input `{layout:"diagram", motionProfile:"kinetic", narrationMode:"voiceover"}`). One bounded autopilot batch completed brief/script/storyboard/editing; the storyboard contains 6 scenes with `diagram.steps`, and the created composition's first scene has 20 layers starting with `diagram-title`. Narration/render/QA/delivery remain pending (render worker not running; P1 acceptance is planning). Three earlier demo productions (`821e459d…`, `a13992f1…`, `ea4edc12…`) were cancelled and left as history.

## Limitations / not available

- **Pricing is unconfigured** (`api_model_pricing` empty): cost estimates cannot show dollar totals; the pipeline computes them when real pricing rows exist (covered by tests). Nothing is invented.
- **Unavailable capabilities**, reported honestly with reasons and alternatives where applicable: AI video generation (`video.generate`), 3D/browser rendering (`render.browser`, browser-renderer worker not deployed/wired), character animation/rigging (`character.animate`), bespoke animation generation (`animation.generate`), web research (`research.web`), music generation (`audio.music`), inline visual analysis (`visual.analyze`), AI diagram generation (`diagram.generate`). Native 2D diagrams (`diagram.builder`) and 2D motion presets (`motion.2d`) are real, deterministic Video Core features added in this increment.
- **No MCP connectors are registered** in this workspace, and MCP tool invocation is **not wired into the production orchestrator stage graph**. Connector entries are catalogued and statically evaluated, never auto-executed; approval does not make them executable by the orchestrator yet. External repository evaluation uses the same connector surface (stdio/http) without cloning or running anything.
- **External skills** (workspace/analysis) require explicit approval before blueprint selection; the evaluator never approves automatically. Built-in skills are trusted.
- **Blueprint execution** re-checks availability and refuses stale blueprints; model bindings are honored for planning, images and voice, and skills are injected as planning guidance. Blueprint stage plans currently include only the P0 stage vocabulary; research/scene-production stages are never available, so those needs appear as gaps.
- The owner account password in `.secrets/owner-login.txt` is stale (invalid credentials); demos sign in with the guest member account (`mzsshan@gmail.com`). The owner password was not reset.
- Any previously pasted secrets should be rotated; `.secrets/` is gitignored and never committed.
