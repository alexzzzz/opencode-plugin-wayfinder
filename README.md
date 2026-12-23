# @alexzzzz/opencode-wayfinder-plugin

Draws a [wayfinder](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/1) map as a
dependency graph inside the opencode TUI and OpenCode Desktop: the map issue is a card above the
columns, a column is a step in the order the work can be taken, and every dependency is an arrow.
The two halves share the same map model, GitHub parser, layering and navigation rules. In the TUI
the wheel decides how much of a ticket shows: below `1x` a ticket is its state mark and its number,
from `1x` up it is a box with its name, and the arrows are drawn either way.

```
 @alexzzzz/opencode-wayfinder-plugin

       ┌─✓ t1: grilling──┐              ╔═● t2: prototype═╗              ┌─○ t3: grilling──┐
       │ Map source      ├t2▸──────────▸╢ Graph layout in ╟t3▸──────────▸┤ Node contents   │
       │ layer           ├t5▸──┐        ║ a panel         ╟t4▸──┐        │ per zoom        │
       └─────────────────┘     │        ╚═════════════════╝     │        └─────────────────┘
                               │                                │
                               │                                │
                               │                                │
                               │        ┌─● t5: task──────┐     │        ┌─○ t4: grilling──┐
                               └───────▸┤ Legend and help │     └───────▸┤ Refreshing the  │
                                        └─────────────────┘              │ map from GitHub │
                                                                         └─────────────────┘

                                                                                     ┌────────────┐
                                                                                     │   selected │
                                                                                     │ ● ready    │
                                                                                     │ ◐ claimed  │
                                                                                     │ ○ blocked  │
                                                                                     │ ✓ done     │
                                                                                     │ ✗ dropped  │
                                                                                     │ ◆ map      │
                                                                                     └────────────┘
 wheel zoom  drag pans  enter open  q close
```

A block writes the state, the id and the type on its top border, wraps the ticket's name in its
body, and grows a row for every line the name needs: a name is never cut. The box is wide enough
that an average name of the map lands on two lines, and a name longer than that makes its own box
taller instead of wider.

Every arrow ends at the ticket it blocks, and a box with several blockers opens a border row for
each one, so three blockers read as three arrows and never as one line that splits. Both ends of a
dependency name the ticket at the other end: the box that unblocks writes `#5▸` on its exit, and the
box that waits reads the same `#5▸` on its entry, so a wire can be followed through a column of
crossings without tracing it with a finger. A dependency that skips a column turns at the row that
column leaves empty, runs under or over the boxes it has nothing to do with, and turns back into the
ticket it blocks: the short way round, not a detour over the whole map, and never through a box.

No two wires ever run along one cell. A wire that would land on the row another wire already runs
along bends over a free row instead, and a map with no free row grows one rather than let the two
merge: two wires in one cell draw as a single line, and that line claims a dependency nobody wrote.
Wires still cross, because a crossing shows two wires meeting in one cell and that is the truth.

The narrowest box already holds an average name of the map in two lines, and each unit of zoom above
1x adds six columns on top of that: the wheel is the only thing that changes a box's width, and a name
never does. The gaps are travel and are sized one by one: a gap is as wide as the wires that cross it,
so a column that unblocks one ticket sits closer to its neighbour than a column that unblocks six, and
the columns keep their order and their edges.

## Colour

Colour carries meaning, never decoration, and it says one thing: the state of a ticket. The frame is
loud only for states that ask for something, a closed ticket is quiet, and its mark keeps the one
colour that says how it ended:

| What | Colour |
| --- | --- |
| ready `●` | the theme's success colour |
| claimed `◐` | the theme's info colour |
| blocked `○` | the theme's yellow: the one state the map asks you to move |
| done `✓` | the theme's success colour, on a quiet frame |
| dropped `✗` | the theme's error colour, on a quiet frame |
| map `◆` | the accent hue |
| the selected ticket | the accent hue on a doubled frame; its mark keeps the state colour |
| edges | faint text |
| the selected ticket's edges | the accent hue |
| warnings | the theme's warning colour |

The type named on the border, the id and the name of a closed ticket are plain text shades, so the
eye sorts a block by its state before it reads anything. Selection is not a state, so a selected
ticket keeps its own mark and only its frame changes: at the glyph level the number takes the accent
instead. The header carries the map's title and, when the map runs past the panel, which sides it
continues on. The card in the corner is the only key: each row copies the block it names, its mark in
the colour of the mark and its word in the colour of the block's frame, so the key is never learned
twice. Every colour comes from the host theme's own tokens, so the map follows the user's theme in
both light and dark mode.

## Install

The package is distributed through a private npm registry, not the public npm registry. With registry access configured:

```sh
opencode plugin add @alexzzzz/opencode-wayfinder-plugin
```

Or keep `@alexzzzz/opencode-wayfinder-plugin@latest` in the `plugins` array of
`~/.config/opencode/opencode.jsonc`.

The package exports a no-op server entry so the server lists it; `/plugins` can then check and update the
whole package with `opencode plugin update @alexzzzz/opencode-wayfinder-plugin@latest`. Restart the TUI, open a session, and run `/wayfinder`. The
command needs a session route: from the start screen it says so instead of opening.

### OpenCode Desktop

The same package also carries the desktop half: `package.json` exports `./gui-experimental`
pointing at `gui/plugin.toml`, and OpenCode Desktop loads the TypeScript sources in `gui/` directly.
Install the package as above, open a session in a repository with a
wayfinder map, and run `/wayfinder` or `Wayfinder: Open map` from the command palette.

The desktop panel shows the same columns of tickets as native cards over a canvas of wires and
arrowheads. Below `72%` zoom the cards collapse to compact mark chips. The header has buttons for
opening the map issue, zooming out, resetting to `100%`, zooming in, fitting the whole map and
refreshing; the footer keeps the selected ticket, its state and an `Open issue` button. The map
stays read-only and reads GitHub through the desktop host's `Process` service and `gh`.

| Input | Action |
| --- | --- |
| click a card | select it; click empty space clears the selection |
| double-click a card | open its issue in the browser |
| drag | pan the map |
| wheel or trackpad pinch | zoom around the pointer; a plain two-finger scroll pans |
| `↑` `↓` `←` `→` | move the selection to the card in that direction |
| `tab` / `shift+tab` | next / previous ready ticket (the frontier) |
| `enter` | open the selected issue |
| `f` | fit the whole map |
| `+` `-` `0` | zoom in, zoom out, reset to 100% |
| `r` | refresh now |
| `escape` / `q` | clear selection / close the panel |

## Keys

| Key | Action |
| --- | --- |
| `/wayfinder` | open the map fullscreen |
| click a block | select it |
| click empty space | clear the selection |
| double-click a block | open its issue in the browser |
| drag with any button, or a finger | pan the map |
| wheel | zoom the map in and out around the pointer |
| sideways wheel | pan the map |
| `↑` `↓` `←` `→` | move the selection to the block in that direction |
| `tab` | next ready ticket (the frontier) |
| `enter` | open the selected issue in the browser |
| `r` | refresh now |
| `q` | close the panel |
| `escape` | close the panel |

While the panel is open it owns the key layer, so these keys act on the map rather than the
composer.

## Where the map comes from

GitHub issues in the current repository: the open issue labelled `wayfinder:map`, its **sub-issues**
as tickets, `wayfinder:<type>` labels as ticket types, the assignee as the claim, and GitHub's
native `blockedBy` dependencies as edges. One `gh api graphql` request per refresh; `gh` must be
installed (it may be off `PATH`). The map refreshes every 30 seconds while the panel is open, and a
failed refresh keeps the last loaded map on screen under an error banner.

A closed ticket shows how it ended: GitHub's `stateReason` decides between a green tick
(`COMPLETED`) and a red cross (`NOT_PLANNED`), and the `wayfinder:cancelled` label forces the cross,
so work dropped for reasons GitHub never heard about still reads as dropped.

Read-only: the panel never claims, closes or creates issues.

## Checking the live GitHub source

The automatic `bun run verify` suite runs offline against fixtures and never needs `gh` or the
network. The live check is a manual smoke run against a real repository:

```bash
bun scripts/verify-source.ts [directory]
```

Run it from inside a clone that has a GitHub remote and an open issue labelled `wayfinder:map`,
with `gh` installed and authenticated (`gh auth login`). The directory argument defaults to the
current one. The script reads the live map over `gh` and prints its summary and the frames the
panel would show. It stays outside `bun run verify` because it needs `gh`, the network and a real
repository.

## Status

Working slice, verified against this repository's own map. The panel opens fullscreen, fills the
terminal, and paints the frame buffer on every host repaint instead of building a Solid text tree,
because slot claims do not re-render on signal changes. Every cell the renderer draws carries a role,
and `src/palette.ts` turns the role into a theme token; the plain text view ignores roles, which
keeps the frames in `notes/` diffable. The wheel zooms in fixed steps from 0.5x to 3x around the
ticket under the pointer, and a scroll stream that is really a finger pans the map instead: a
terminal reports both the same way, so `src/wheel.ts` weighs the clock and the pointer. Below 1x a
ticket is a status mark with its number, and from 1x up it is a box whose border carries the state,
the id and the type and whose body wraps the name. Every box on a map has the same width at a zoom,
so two maps read the same way; the width comes from the top border, from two lines of an average name
and from the zoom, never from a particular name, and a longer name makes its own box taller. A map
larger than the window pans, with the header marking the sides where it continues. Not built yet: the
local `.wayfinder/` markdown source.

Set `WAYFINDER_DEBUG=1` to append panel events to `temp/wayfinder.log`.
