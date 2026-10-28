# opencode-plugin-wayfinder

Draws a [wayfinder](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/1) map as a
dependency graph inside the opencode TUI: columns are dependency depth, glyphs are status, and the
selected ticket shows its wiring.

```
 Wayfinder map: an OpenCode terminal gr…            ● 1 ready  ○ 0 blocked  × 6 done overview

×          ×  ┼┼──────×──────────▣
              ││
×          ×──┼│
               │
           ×───┼
```

## Install

```bash
bun install
bun run build
```

Then add the repository to `plugins` in `~/.config/opencode/cli.json`:

```json
"plugins": ["file:///G:/repos/opencode-plugin-wayfinder"]
```

Restart the TUI, open a session, and run `/wayfinder`. The command needs a session route: from the
start screen it says so instead of opening.

## Keys

| Key | Action |
| --- | --- |
| `/wayfinder` | open the panel |
| drag with the mouse | pan the map |
| wheel | pan vertically |
| `↑` `↓` `←` `→` | move the selection |
| `tab` | next ready ticket (the frontier) |
| `enter` | open the selected issue in the browser |
| `f` | switch overview ↔ detail |
| `r` | refresh now |
| `q` | close |

While the panel is open it owns the key layer, so these keys act on the map rather than the
composer.

## Where the map comes from

GitHub issues in the current repository: the open issue labelled `wayfinder:map`, its **sub-issues**
as tickets, `wayfinder:<type>` labels as ticket types, the assignee as the claim, and GitHub's
native `blockedBy` dependencies as edges. One `gh api graphql` request per refresh; `gh` must be
installed (it may be off `PATH`). The map refreshes every 30 seconds while the panel is open.

Read-only: the panel never claims, closes or creates issues.

## Status

Working slice, verified against this repository's own map. The panel paints the frame buffer on
every host repaint instead of building a Solid text tree, because slot claims do not re-render on
signal changes. Not built yet: the local `.wayfinder/` markdown source, mouse, and npm publishing.

Set `WAYFINDER_DEBUG=1` to append panel events to `temp/wayfinder.log`.
