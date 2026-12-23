# Wave 1 vendored sources

Selected source files from the four Capability Expansion Wave 1 repositories,
copied here so the integration is reviewable, reproducible and licensed.

| Directory | Source | Commit | License |
| --- | --- | --- | --- |
| `huashu/` | https://github.com/alchaincyf/huashu-art-motion (v1.3.2) | `ca7faa69ef7fd4e811a097ed4363d04810767157` | MIT; selected fonts OFL 1.1 (see `huashu/fonts/LICENSES.md`, `OFL.txt`) |
| `papercraft/` | https://github.com/xikhar/papercraft | `30e9aaff8aa244e2237f3ea8921952dcd2e8cda8` | MIT |
| `lineart/` | https://github.com/JDhruv14/line-art-animation | `f9be468823ce9efa763be038dca1a90077d2404e` | MIT |
| `hyperframes/` | https://github.com/heygen-com/hyperframes | `87fa1cb5518dad5f6ddab35e943402455e7c5de7` | Apache-2.0 (`LICENSE`, `CREDITS.md`) |
| `gsap/` | gsap npm 3.15.0 (`dist/gsap.min.js`) | npm package | GSAP Standard "No Charge" license (see `gsap/package.json`) |

Only the pieces used by our adapters are vendored:

- **Huashu**: Canvas runtime libraries loaded by `clip.html`, selected grammar
  modules (`t1_3b1b`, `t3_finance_chart`, `y3_whiteboard`, `y5_kinetic_type`),
  the clip runtime (`clip.js`) and a small subset of fonts. Python tooling,
  showcase assets, reference films and Three.js are not vendored.
- **Papercraft**: `paperkit-2d.js`, `paper-motion.js`, `paper-sound.js` and the
  fixed `harness-2d.js`. The 3D kit, example world and gallery are not vendored.
- **Line Art**: `ink.ts`, `gait.ts`, `motion.ts`, `daynight.ts`. Plugin
  manifests, MCP server and examples are not vendored.
- **HyperFrames**: not vendored as source; the official `hyperframes` npm CLI is
  a dependency of `services/browser-renderer` and runs as an isolated subprocess.
  Only `LICENSE` / `CREDITS.md` are kept here for attribution.
- **GSAP**: `dist/gsap.min.js` is inlined into generated HyperFrames compositions.

## Rebuild generated runtimes

Our adapters and generated runtime strings live outside this directory:

```bash
node scripts/wave1/build-vendors.mjs
```

This writes:
- `apps/web/src/lib/production/creative-engines/vendor/huashu-runtime.ts`
- `apps/web/src/lib/production/creative-engines/vendor/papercraft-runtime.ts`
- `apps/web/src/lib/production/creative-engines/vendor/lineart-runtime.ts`
- `apps/web/src/lib/production/creative-engines/vendor/gsap-runtime.ts`

The Papercraft and Line Art scenes in `scripts/wave1/*-entry.*` are original
Imagineer Labs adapters written against the vendored kits; they are not copied
example content. See `docs/WAVE1_CAPABILITY_EXPANSION.md` for the capability
contracts, security review and limitations.
