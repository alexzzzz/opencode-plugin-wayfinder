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

The package lives in the private registry `https://npm.bunny-kingsnake.ts.net/`. Pushing `main`
publishes it through the tracked `.githooks/pre-push` hook (enabled by `prepare`, or run
`git config core.hooksPath .githooks` once): it refuses uncommitted tracked changes and
untracked files that `npm pack` would include, including gitignored files, except gitignored files
under `publishGenerated` paths (`dist`), which the publish check rebuilds, and skips branches,
tags, and up-to-date pushes. If the local version is unpublished, it publishes
and the push continues; if the version is already published, `scripts/publish-registry.mjs`
picks the first version not already published, bumping by the requested kind (default patch),
the hook commits `chore: release <version>`, and the push stops, so run `git push` again.
The script runs `npm run check`, packs the tarball and uploads it over SSH to the registry
host. To publish manually instead, run `bun run publish:registry`, commit the bumped
manifests (including `gui/plugin.toml`), and push with `git push --no-verify`.

Every change to the plugin is published and installed. After pushing `main`, run
`opencode plugin update @alexzzzz/opencode-wayfinder-plugin@latest` and `opencode plugin check`;
the host loads the published package from the registry, never a local copy. A change that is
not published and updated is not done.

## Agent skills

### Issue tracker

Issues live as GitHub issues in `alexzzzz/opencode-plugin-wayfinder`, driven by the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles, each label string equal to its role name. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Coding standards

Judgement calls a reviewer enforces, where `typecheck`, `verify` and CI cannot decide. See `CODING_STANDARDS.md`.
