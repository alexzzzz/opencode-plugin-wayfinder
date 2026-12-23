# @alexzzzz/opencode-wayfinder-plugin

An OpenCode plugin that renders a wayfinder map as a dependency graph in the terminal and in OpenCode Desktop.

## How the map is drawn

Read `notes/graph-layout.md` before changing `gui/core/layout.ts` or `src/render.ts`: it is the
design of the TUI pipeline — layering, ordering, wire routing, box widths, gaps, zoom levels.
`src/` re-exports the shared model, layout and navigation from `gui/core/`. `notes/frames.txt`
is the recorded TUI picture, written by `bun run frames`; `bun run frames:print` shows it.

`src/server.ts` is a no-op server entry: it exists only so the server lists the package for `/plugins`
updates; all TUI and Desktop behavior stays in the TUI and GUI entries.

The desktop half lives in `gui/`: `plugin.toml` is the manifest (contract 1.22, `process`
capability), `init.ts` owns the panel, commands, input and refresh timer, `render.ts` builds
native cards over a canvas of wires, `core/map-layout.ts` and `core/camera.ts` hold the pure
world geometry and camera maths, `core/github.ts` parses the GraphQL response, and
`core/github-loader.ts` owns the shared `gh` command sequence and error mapping. `source.ts` runs
those commands through the host `Process` service. Desktop loads these `.ts` files directly; there
is no separate GUI build. Keep GUI logic in pure modules under `gui/core/` so
`scripts/verify-gui.ts` can check it without the app.

In the terminal half, `src/controller.ts` owns per-session panel state, the painting cache and
the key/timer lifecycle; `src/render.ts` clips hit rectangles to the painted map rows and returns
the painted/clipped facts checks read instead of recomputing the clip.

## Publishing

Pushing `main` publishes: the pre-push hook runs `publish:registry`; when the version is taken it bumps it, commits `chore: release <version>` (also bumping `gui/plugin.toml`) and stops the push, so push again. Then run `opencode plugin update @alexzzzz/opencode-wayfinder-plugin@latest` and `opencode plugin check`; the host loads the published package from the registry, never a local copy. Registry, hook and manual-publish procedure: "Плагины OpenCode" in the global `AGENTS.md`.

## Agent skills

### Issue tracker

Opening, reading or triaging an issue: `docs/agents/issue-tracker.md`.

### Triage labels

Applying or reading triage labels: `docs/agents/triage-labels.md`.

### Domain docs

Glossary and ADR conventions: `docs/agents/domain.md`.

### Coding standards

Judgement calls a reviewer enforces, where `typecheck`, `verify` and CI cannot decide. See `CODING_STANDARDS.md`.
