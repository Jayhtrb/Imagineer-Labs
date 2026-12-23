# Cinetic Studio — installed motion-design skill

[Cinetic](https://github.com/Leonxlnx/cinetic) (**v3**, MIT) is a motion-design skill for coding
agents: given a brief, the agent writes original code (Python/Skia, WebGL, or another renderer),
scores the interface, and delivers a launch film, feature update, visual article, kinetic
typography piece or VFX scene — **plus the editable source** to change it. It is not a template
library and not a video model; the film is authored per brief and rendered locally with FFmpeg.

This repository installs the **`cinetic-studio`** skill (the v3 Studio). The older `cinetic`
(Remotion kit) skill is not installed because Remotion is not wired into this repository.

## Source and attribution

- Upstream: https://github.com/Leonxlnx/cinetic (branch `main`)
- Commit installed: `ba59853731b5c1a8053fcdc979120f62921ce040`
- License: MIT, © 2026 Leonxlnx (see `.agents/skills/cinetic-studio/LICENSE.txt`)
- Installed via the `skills` CLI: `skills add https://github.com/Leonxlnx/cinetic --skill cinetic-studio -p -y --copy` (the CLI's final summary line fails on Node 20 because `Map.groupBy` is missing; the files and lockfile are installed correctly).

## What is installed

| Path                                                          | Purpose                                                                                                                                                                                   |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.agents/skills/cinetic-studio/`                              | Canonical skill bundle: `SKILL.md`, `scripts/` (13 Python tools), `references/` (direction, tools, effects, type/VFX, catalog), `assets/` (local HTML review pages), `agents/openai.yaml` |
| `.claude/skills/cinetic-studio/`                              | Copy linked by the skills CLI for Claude Code-style agents                                                                                                                                |
| `skills-lock.json`                                            | Skills CLI lock entry (source, commit, hash, path)                                                                                                                                        |
| `.venv-cinetic/`                                              | Local Python environment (gitignored): Python 3.11 + `numpy`, `scipy`, `skia-python`, `uharfbuzz`, `opencv-python-headless`                                                               |
| `scripts/setup-cinetic-studio.sh`                             | Recreates `.venv-cinetic/` and checks FFmpeg/ffprobe                                                                                                                                      |
| `supabase/migrations/20261229000000_cinetic_studio_skill.sql` | Built-in **Cinetic Studio Direction** skill for the Imagineer Skill Library (applied live)                                                                                                |

The skill is available to DSH/agent sessions in this workspace (the catalog now includes
`cinetic-studio`). The skills CLI's global copy under `~/.agents/skills/` was not written because
the sandbox blocks writes outside the workspace; the project-level install is what DSH loads.

## Environment setup

Requirements: Python 3.10+, FFmpeg with libx264 and `ffprobe`. Node 22+ is only required for the
uninstalled Remotion kit.

```bash
# from the repo root (already done on this machine)
bash scripts/setup-cinetic-studio.sh

# on this host, PyPI is reached through the local proxy:
HTTP_PROXY=http://127.0.0.1:8899 HTTPS_PROXY=http://127.0.0.1:8899 \
  bash scripts/setup-cinetic-studio.sh
```

The environment is at `.venv-cinetic/bin/python`. Run Cinetic tools with that interpreter:

```bash
.venv-cinetic/bin/python .agents/skills/cinetic-studio/scripts/fx_preview.py --sheet out/FX.png
.venv-cinetic/bin/python .agents/skills/cinetic-studio/scripts/fx_preview.py --case transfer --width 640 --movie out/transfer.mp4
```

The skill's own reference (`references/tools.md`) lists every tool: `stage.py` (render/mux),
`fx.py`/`fx_preview.py` (compositing effects and test plates), `kinetic.py`, `lettering.py`,
`motion.py`, `sound.py` (music/SFX catalog + credits), `rhythm.py` (beat map), `listen.py`
(listening room), `review.py`/`tempo.py`/`study.py` (review, pace, frame study).

## Using it for future videos

Ask the agent to use the skill, for example:

> Use Cinetic Studio to make a 20-second launch film for feature X. Start in action, keep one
> visual rule, deliver 1920x1080 at 60fps with a score, and include the editable source.

The agent loads `cinetic-studio`, reads `references/effects.md`, `references/launch.md` and
`references/tools.md`, writes a film project outside the skill folder, renders with `.venv-cinetic`,
and reviews the exported file (pace, cadence, audio, muted-at-phone-width check). Deliverables stay
as a project folder with the movie, source and credits.

## Verification on this machine

- Python imports: numpy 2.4.6, scipy 1.17.1, skia-python 144.1, uharfbuzz 0.57.0, opencv 5.1.0.
- `fx_preview.py --sheet /tmp/cinetic-smoke/FX.png` → 1600×1440 PNG (2.36 MB), all eight effect
  mechanics rendered.
- `fx_preview.py --case transfer --width 640 --movie /tmp/cinetic-smoke/transfer.mp4` → H.264,
  640×360, 60 fps, 1.6 s, 263 KB in ~8 s.
- Upstream example `examples/jump/ink.py --frame 270` (fetched to `/tmp/cinetic-repro`) →
  1920×1080 PNG `Cobalt-270.png` (1.6 MB) in ~10 s; visually inspected (blue/orange ink splash
  around the word "jump").

## In the Imagineer app

- **Skill Library:** migration `20261229000000_cinetic_studio_skill.sql` seeds a built-in
  `technique` skill **"Cinetic Studio Direction"** (id `f538a741-269a-47d8-bf03-58585f2598a0`,
  source `builtin`). It is visible to every workspace, read-only, and the AI Director's capability
  planner can select it as Creative guidance for future productions. Its `content` is structured
  guidance only (first ~900 chars are what the planner injects); **no code is executed**.
- **Agent workflow:** the `cinetic-studio` skill bundle in `.agents/skills/` + `.venv-cinetic` is
  what makes actual Cinetic films on this machine. DSH/agents use it when asked.

### Boundaries (intentional)

- The web app does **not** run the Cinetic Python scripts or execute agent-generated Python. The
  Imagineer production pipeline still renders through its existing engines (browser renderer /
  native composition renderer); Cinetic is an agent-authored film workflow plus direction guidance
  in the Skill Library.
- An automated in-app "Cinetic engine" (brief → LLM-authored Python → sandboxed Python render
  worker → stored MP4) would be a separate capability/service and is not part of this install.
- The skill's music/SFX catalog (`references/catalog.json`) points at external recordings; none are
  downloaded. Clear the terms for the specific recording and intended distribution before using it
  in a published film.
- The Remotion kit (`skills/cinetic`, v2) is not installed — Remotion is not wired into this repo
  (see `docs/VIDEO_TOOLS.md`); the v3 Studio does not need it.

## Updating

```bash
skills update cinetic-studio          # from the repo root; keeps .agents/skills + skills-lock.json
bash scripts/setup-cinetic-studio.sh  # only if the dependency list changed
```

Re-check the local environment note appended to `SKILL.md` after an update; re-apply it if needed.
