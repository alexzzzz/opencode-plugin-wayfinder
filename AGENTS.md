# @alexzzzz/opencode-wayfinder-plugin

An OpenCode TUI plugin that renders a wayfinder map as a dependency graph in the terminal.

## How the map is drawn

Read `notes/graph-layout.md` before changing `src/layout.ts` or `src/render.ts`: it is the
design of the whole pipeline — layering, ordering, wire routing, box widths, gaps, zoom
levels. `notes/frames.txt` is the recorded picture, written by `bun run frames`;
`bun run frames:print` shows it.

## Publishing

The package lives in the private registry `https://npm.bunny-kingsnake.ts.net/`. Run
`bun run publish:registry` to publish it: `scripts/publish-registry.mjs` picks the first
version not already published, bumping by the requested kind (default patch), runs
`npm run check`, packs the tarball and uploads it over SSH to the registry host.

## Agent skills

### Issue tracker

Issues live as GitHub issues in `alexzzzz/opencode-plugin-wayfinder`, driven by the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles, each label string equal to its role name. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Coding standards

Judgement calls a reviewer enforces, where `typecheck`, `verify` and CI cannot decide. See `CODING_STANDARDS.md`.
