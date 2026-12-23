# Prototype: graph layout in a terminal panel

Ticket: [#3](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/3). Answers how a
dependency graph of 30–60 tickets should be laid out in a panel of roughly 60–100 columns by 20–35
rows, given the rendering limits found in #2 (text cells, no images, `renderAfter` for raw cells).

Frames produced by the prototype are in [frames.txt](./frames.txt). Rebuild them with
`bun run frames` and print them with `bun run frames:print`.

The shared model, layering and navigation now live under `gui/core/` so the desktop GUI can use
them too; the desktop card and wire geometry is in `gui/core/map-layout.ts` and its camera in
`gui/core/camera.ts`. The files under `src/` remain the TUI renderer and thin re-export shims.

## What was built

| File | Role |
| --- | --- |
| `src/layout.ts` | Pure layout: layering, ordering, edge routing and layout warnings, plus `frontierOf`, `shortId` and `measureColumns`. No terminal, no renderer. |
| `src/width.ts` | TUI import path over `gui/core/width.ts`: pure display width that splits text into grapheme clusters and measures columns with the runtime's terminal width facility (`Bun.stringWidth`), with a wide East Asian and emoji estimate for hosts without it. Also owns the shared greedy wrap used by the TUI grid and Desktop card titles. |
| `src/grid.ts` | Cell grid with box-drawing glyph merge, display-width text and line runs, clipping, wrapping, rows and cell roles. The grid keeps one entry per terminal column, with an empty continuation cell after a wide glyph. |
| `src/paint.ts` | Host-agnostic panel paint: writes the cell grid to a paint sink as one whole grapheme cluster per non-continuation cell at its grid column, preserving each cell's colours. |
| `src/legend.ts` | Legend card: plans its rows for the panel height and draws the key in the bottom-right corner. |
| `src/render.ts` | Sizes, lays out and paints the picture at every zoom: wires, arrows, references, mark and box levels, header, footer, warning row and legend. Box widths measure titles by display columns. Caches the laid-out scene and each selection's map layer, so panning offsets the cached layer and hit rectangles rather than repainting the wires and boxes. Returns the painting: rows, the one-column-per-cell `cells` grid and roles, clipped rectangles for painted tickets only (header, warning, footer and rows past the map area are chrome), the layout, its offset, its map area, and the view it was built for. |
| `src/map.ts` | The map model (`MapGraph`) and the ticket warning formatter (`ticketWarning`). |
| `src/source/github.ts` | TUI GitHub source adapter: runs the shared `gh` load sequence through Bun; the pure parser lives in `gui/core/github.ts`. |
| `src/view.ts` | Pure view maths: selection compensation and zooming around a pointer, with no Solid or plugin state. |
| `src/cursor.ts` | Zoom-to-pointer pin maths: the ticket under the pointer and the screen cell to keep there. |
| `src/pan.ts` | Mouse pan maths: grab start, drag offset and scaled pan. |
| `src/zoom.ts` | Zoom steps, clamping, spacing scale and label formatting. |
| `src/wheel.ts` | Scroll gesture classification: wheel notches against a touchscreen finger stream. |
| `src/nav.ts` | Arrow-key navigation over the geometry on screen. |
| `src/click.ts` | Click, double-click and pan state machine. |
| `src/palette.ts` | Maps cell roles to host theme colours. |
| `src/controller.ts` | Per-session terminal panel state — snapshot, in-flight load, selection and picked state, pan, zoom, painting cache — plus the panel lifecycle: one key listener and one refresh timer bound to the live focused panel, released on close, slot replacement or disposal. A refresh follows the current directory and discards results from an old directory. |
| `src/tui.tsx` | The plugin panel: host slot and open-command wiring, mouse, keyboard and wheel dispatch, and the frame painted through the panel box's `renderAfter` hook via `paintCells` into the host buffer's `drawText`, one whole cluster per cell. Session state, the painting cache, keys and timer are owned by `src/controller.ts`. |
| `scripts/prototype.ts` | A synthetic 40-ticket map, written as six frames at the two panel sizes, 80×30 and 150×45. |

The layout, grid, paint, legend and renderer are renderer-agnostic on purpose: `src/tui.tsx`
builds the frame at paint time and writes the cell grid into `OptimizedBuffer` through the
panel box's `renderAfter` hook (a slot claim does not pick up fine-grained signal updates, so
the frame is not a reactive text tree). The writer skips continuation cells and draws each
whole grapheme cluster with the host's `drawText` at its grid column, so wide glyphs and
multi-codepoint clusters keep one column per cell. The layout can be checked in a terminal
before any plugin is installed.

## Algorithm

**Layering.** Longest path from the sources gives every ticket its earliest column, one right of its
deepest blocker, and then the columns are pulled right: a ticket moves as late as its first
dependent allows, while a ticket nothing waits for keeps the column it has. That is the difference
between a hub sitting as far left as it can and a hub sitting one column before its fan, and on a map
of nine parallel chains it turns nine long wires into nine short ones. Columns that no ticket lands in
are dropped, and cycles and blockers that are not in the set produce a warning line instead of a hang,
which matters because a wrong map must not freeze the renderer.

**Ordering.** Barycenter within each layer: sort by the mean row of the neighbours in the previous
layer, reindex, then sweep from the last layer back using successors, alternating four times. Ties
keep their previous order, so the picture is stable between refreshes instead of reshuffling on
every redraw.

**Edge routing.** Edges leave the right side of a node and enter the left side of its dependent. Each
edge gets its own row on both borders: blockers enter at rows of their own, dependents leave at rows
of their own, placed top to bottom in the order of the boxes they lead to, so two edges of one box
never cross and a box with three blockers reads as three arrows instead of one line that splits. The
port is the border cell itself, so a connector that lands turns the frame into `├` or `┤` (and `╟` or
`╢` on the selected box); a glyph's port sits in the free cell beside its label, and the label grows
rows to give every edge its own port cell on each side, repeating its mark and id on every port row
so the arrowhead lands beside the ticket's label, touching it.

The router holds one rule at both zoom levels: two wires never use one cell in the same direction.
A wire leaves on its source port's row, runs down its own lane in the gap, and enters on its target
port's row; when a lone wire's entry row is another wire's exit row, the two runs would merge into a
single line, which is how a map came to draw nine dependencies as one wire. So the lanes of a gap are
ordered by a rule first and by target row second: a wire whose exit stands on another wire's entry
row takes a lane left of it, and a pair of rows that point at each other bends one wire instead. A
wire that skips a column picks its corridor row from the rows no port run of another wire uses, and
a short wire whose bend finds no free existing row or column uses a free row below the map within
the same bounded growth budget, raising the reported map height. A map that runs out of rows grows
one. When a gap still cannot hold a wire after widening, the layout throws instead of laying the
wire over another cell, so it never falls back to sharing a cell silently. Wires still
cross, and a crossing is honest: two wires meet in one cell and read as a crossing,
while two wires along one row read as one wire. Cells hold a bitmask of the lines passing
through them and render as the matching glyph (`┼`, `├`, `─`, …), so crossings and junctions appear
without special cases.

A box grows a row for every edge that meets it, up to the height its name needs; that height is what
lets the ports stay apart. In the box level every dependency names its target at its exit: the box
that unblocks writes `#5▸` right after its border, on the row the wire leaves by. Following a wire
through a column of crossings is work; reading the number off its exit is not. A dependency that
skips a column is a wire too: it turns at a row the column leaves empty and no run of another wire
uses, runs along it past the boxes it has nothing to do with, and turns back into the ticket it
blocks. The row is the nearest such row to the middle of the two ports, so the wire takes the
shortest route the map leaves open. Each gap between columns reserves the cells its own exit
references need, so a number never sits on a lane.

**One zoomable map, mark and box levels.**

- Columns are the order the work can be taken in; the mark is the state: `●` frontier, `◐` claimed,
  `○` blocked, `✓` closed as done, `✗` closed without the work, `◆` the map itself. Selection is not
  a state, so it gets no mark: the selected box wears the accent on a doubled frame and the selected
  glyph takes the accent on its number.
- Below 1x a ticket is one mark and its number (`✓ #4`). From 1x up it is a box: the frame in the
  state's colour, and on the top border the state, the id and the type (`✓ #4: grilling`); the body
  holds the name and the claim, and a name is never cut — it takes the rows it needs and the box
  grows. The box width is set by the widest top border, by two lines of an average name of the map,
  and by the zoom; never by a particular name, so two maps read the same way and one long name does
  not widen a column.
- The arrows are drawn at every level, so a reader who zooms out to see the whole graph still sees
  who blocks whom, and can say which ticket is which without zooming back in. Each gap widens to
  hold one lane per edge that crosses it, so two wires do not share a cell; a dense map still pays
  for this in crossings — 40 tickets and 55 edges is more than a grid of labels can carry — so the
  box map is the one meant for reading and the mark map is for finding your way around. The wheel
  moves between the levels, so one mode answers both "what can I take now" and "what is this".
- A closed ticket goes quiet: its frame is as faint as the wires, its name is muted, and only the
  mark keeps a colour — green for done, red for dropped. Finished work stops pulling the eye while
  still saying how it ended.

## What the frames show

Every dependency is drawn at every zoom, so the whole wiring is visible without moving the
selection: a short arrow where the columns are adjacent, and a wire that steps through the empty
rows of the columns it crosses where the dependency skips a column, with the target's id on the
source's exit. At 40 tickets and about 55 edges the wires cross a lot — a panel of eighty cells by
thirty cannot spread a wide fan without crossings — but each one of them stays a line of its own:
`scripts/verify-wires.ts` counts the cells two wires run through in the same direction and fails
when the count is not zero. The selected ticket still reads first, because its box is drawn double,
its own edges take the accent hue, and the view centres on it when the graph is wider than the panel.

Drawing only the selected ticket's own edges was the cleaner picture, but it hid the wiring until the
selection walked over it, and one visible edge on a 7-edge map is indistinguishable from a map with no
edges at all.

## The map is a card, not a node

The map issue was a node of its own, type `map`, connected to every ticket, because every ticket
belongs to it. On a real map that containment outnumbers the real dependencies: 17 lines saying
"belongs to this map", which is true of every box on the screen and therefore says nothing. It is
drawn as a card above the columns instead, with no column of its own and no wires, so the columns
start at the first ticket and the picture is only the dependencies.

## Fitting and clipping

- The panel input carries the width, not the height, and setup runs before the renderer has
  measured the terminal. The panel therefore takes its row count from the renderer, re-read on a
  resize and on every repaint, which is what makes a fullscreen map cover the screen instead of
  stopping at a guessed 30 rows.
- Every box of a map has the same width. It comes from the widest top border (`✓ #16: prototype`),
  from two lines of an average name of the map, measured in display columns, and from the
  zoom: the floor is the larger of the first two and a readable minimum of sixteen columns,
  and each unit of zoom above 1x adds six columns. A name longer than the width makes its own
  box taller, a row per line, and no name is ever cut.
- The gap between columns is travel, not style: it stays as narrow as its lanes and the exit
  reference allow, holding one lane per edge that crosses it and the `#id▸` the source writes. Each
  gap is sized on its own, so a column that unblocks one ticket sits closer to its neighbour than
  one that unblocks six: the columns keep their order and their edges, and only the distance
  between them differs.
- A map wider or taller than the panel is not squeezed to fit: it pans, and the header
  marks the sides where the rest of it continues (`▲▼◄►` beside the zoom label).
- Rows are dealt the same way: the stack of boxes in the tallest column sets the height, the gaps
  grow by a row or two when the panel has room, and the graph is centred in what is left.
- An edge that skips layers crosses the columns in between at the rows they leave empty, so no box is
  ever pierced and the wire takes the shortest route the boxes allow.
- The view centres on the selection and clamps its offset, so a graph wider than the panel pans
  with the cursor instead of being cut at the left edge.
- An arrow key walks the map as it is drawn: the block on that side of the selection wins, a block in
  the same row or column beats a diagonal one that starts closer, and an empty side leaves the
  selection where it is rather than wrapping to the far end of the map.
- The header is the title and the view state: the sides the map continues on and the zoom factor,
  left out at the default 1x. It carries no status counts: the card already names every state and
  a second key across the top would compete with the map for the first thing the eye lands on.
- The key is a small card in the bottom-right corner, one state per row, drawn last so it sits on top
  of the map. Each row copies the block it names: the mark takes the colour the map paints that mark,
  and the word takes the colour of the block's frame, so a finished ticket reads as quietly here as on
  the map. Selection has no mark of its own, so its row is the word alone in the accent. The card
  never touches the footer, keeps a clear row under the header, and a short panel drops
  the `selected` and `map` rows before it drops a status, then drops the card entirely rather than
  squeeze the map. A check that reads the map must skip the card's cells: the map is pannable, so a
  ticket behind the card is off the visible map rather than truncated. Warnings share the warning row
  to the left of the card. Clicks, drags and wheel events on the header, clear row, warning row,
  footer, legend and clipped overflow rows act as chrome: they name no ticket, clear nothing and do
  not zoom or pan.
- Boxes erase their own interior before their title is drawn, which is what keeps edges from showing
  through a node (the quirk recorded in #2).

## Where the map comes from

`gui/core/github-loader.ts` owns the shared GitHub CLI load sequence used by both the TUI
(`src/source/github.ts`) and Desktop (`gui/source.ts`) adapters. Those adapters only execute the
finished commands (Bun's spawn or the host `Process` service), so both halves send the same `gh`
commands and map the same results and errors. The `gh` CLI owns the credentials: the panel never
holds a token. The loader finds the repository and the open issue labelled `wayfinder:map`, then
makes one `gh api graphql` request per refresh. The request returns the map issue and its first
page of sub-issues with state, `stateReason`, labels, assignee and `blockedBy` dependencies.
`parseGithubMap` turns the decoded payload into a `MapGraph` with no `gh`, network or repository
behind it, so fixture checks can pin what the parser does.

- **Types.** A `wayfinder:<type>` label sets the ticket type (`research`, `prototype`, `grilling`,
  `task`). A sub-issue with no valid type label is skipped with a warning naming its issue number;
  labels that do not match the `wayfinder:` prefix or name an unknown type are ignored, never
  guessed.
- **Closure.** A closed ticket is done by default; GitHub's `stateReason: NOT_PLANNED` makes it
  dropped, and the `wayfinder:cancelled` label overrides the outcome to dropped.
- **Warnings.** The query asks for `totalCount` beside the nodes of sub-issues, labels, assignees
  and blockers. When the returned node count is smaller than `totalCount`, the parser adds a
  warning naming the issue and collection (for example `#12 labels truncated: 20 of 23 returned`).
  There is no automatic pagination: refresh stays one request per cycle. Source warnings stay on the
  map graph and are passed to the painting as view input, separate from the ticket list. The warning
  row joins a failed-refresh error, the source warnings and the layout's own warnings, and clips the
  line to the room left of the legend card; the graph keeps the full source list for diagnostics.

## Related tickets

- Glyph vocabulary: [#6](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/6).
- GitHub source: [#4](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/4).
- Keys, focus and refresh: [#7](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/7).
