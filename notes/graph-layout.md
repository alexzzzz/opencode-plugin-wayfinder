# Prototype: graph layout in a terminal panel

Ticket: [#3](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/3). Answers how a
dependency graph of 30–60 tickets should be laid out in a panel of roughly 60–100 columns by 20–35
rows, given the rendering limits found in #2 (text cells, no images, `renderBefore` for raw cells).

Frames produced by the prototype are in [frames.txt](./frames.txt). Rebuild them with
`bun scripts/prototype.ts`.

## What was built

| File | Role |
| --- | --- |
| `src/layout.ts` | Pure layout: layering, ordering, edge routing. No terminal, no renderer. |
| `src/render.ts` | Cell grid with box-drawing merge and the picture at every zoom. Returns the painting: rows and roles, one rectangle per ticket, the layout, its offset, and the view it was built for. |
| `scripts/prototype.ts` | A synthetic 40-ticket map, rendered at 80×30, 150×45 and 62×24. |

Both modules are renderer-agnostic on purpose: the TUI layer from the #2 sketch writes the same
cell grid into `OptimizedBuffer` through `renderBefore`, so the layout can be checked in a terminal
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
`╢` on the selected box); a glyph is one cell and its own port, so the line stops in the cell beside
it and the arrowhead goes in that cell, touching the mark.

The router holds one rule: two wires never use one cell in the same direction. A wire leaves on its
source port's row, runs down its own lane in the gap, and enters on its target port's row; when a
lone wire's entry row is another wire's exit row, the two runs would merge into a single line, which
is how a map came to draw nine dependencies as one wire. So the lanes of a gap are ordered by a rule
first and by target row second: a wire whose exit stands on another wire's entry row takes a lane
left of it, and a pair of rows that point at each other bends one wire instead. A wire that skips a
column picks its corridor row from the rows no port run of another wire uses, and a map that runs out
of rows grows one; the router never falls back to sharing a cell. Wires still cross, and a crossing
is honest: two wires meet in one cell and read as a crossing, while two wires along one row read as
one wire. Cells hold a bitmask of the lines passing through them and render as the matching glyph
(`┼`, `├`, `─`, …), so crossings and junctions appear without special cases.

A box grows a row for every edge that meets it, up to the height its name needs; that height is what
lets the ports stay apart. Every dependency names its far end at both of its ends: the box that
unblocks writes `#5▸` right after its border, on the row the wire leaves by, and the box that waits
reads `#5▸` on the row the wire enters. Following a wire through a column of crossings is work;
reading the number off either end is not. A dependency that skips a column is a wire too: it turns at
a row the column leaves empty and no run of another wire uses, runs along it past the boxes it has
nothing to do with, and turns back into the ticket it blocks. The row is the nearest such row to the
middle of the two ports, so the wire takes the shortest route the map leaves open. Each gap between
columns reserves the cells its own exit references need, so a number never sits on a lane.

**One map, detail by zoom.**

- Columns are the order the work can be taken in; the mark is the state: `●` frontier, `◐` claimed, `○` blocked,
  `✓` closed as done, `✗` closed without the work, `◆` the map itself. Selection is not a state, so
  it gets no mark: the selected box wears the accent on a doubled frame and the selected glyph takes
  the accent on its number.
- From 1x the map draws each ticket as a box: the frame in the state's colour, and on the top border
  the state, the id and the type (`✓ #4: grilling`); the body holds the name and the claim, and a
  name is never cut — it takes the rows it needs and the box grows. The box width is set by the
  widest top border, by two lines of an average name of the map, and by the zoom; never by a
  particular name, so two maps read the same way and one long name does not widen a column. Below 1x
  a ticket is one mark, and the arrows stay drawn at every level: a reader who zooms out to see the
  whole graph still has to see who blocks whom. The wheel moves between the levels, so one mode
  answers both "what can I take now" and "what is this".
- A closed ticket goes quiet: its frame is as faint as the wires, its name is muted, and only the
  mark keeps a colour — green for done, red for dropped. Finished work stops pulling the eye while
  still saying how it ended.
- Below 1x a ticket is one mark and its number (`✓ #4`), and the arrows stay drawn: a reader who
  zooms out to see the whole graph still has to see who blocks whom, and be able to say which ticket
  is which without zooming back in. Each gap widens to hold one lane per edge that crosses it, so two
  wires do not share a cell; a dense map still pays for this in crossings — 40 tickets and 55 edges is
  more than a grid of labels can carry — so the box map is the one meant for reading and this one for
  finding your way around. The wheel moves between the levels, so one mode answers both "what can I
  take now" and "what is this".

## What the frames show

Every dependency is drawn once the tickets are boxes, so the whole wiring is visible without moving
the selection: a short arrow where the columns are adjacent, and a wire that steps through the empty
rows of the columns it crosses where the dependency skips a column, with the target's id on the
source's exit and the source's id on the target's entry. At 40 tickets and about 55 edges the wires
cross a lot — a panel of ninety cells by thirty cannot spread a wide fan without crossings — but each
one of them stays a line of its own: `scripts/verify-wires.ts` counts the cells two wires share and
fails when the count is not zero. A map that dense still reads better as a state grid with one detail
opened than as one picture. The selected ticket still reads first, because its box is drawn double,
its own edges take the accent hue, and the view centres on it when the graph is wider than the panel.

Drawing only the selected ticket's own edges was the cleaner picture, but it hid the wiring until the
selection walked over it, and one visible edge on a 7-edge map is indistinguishable from a map with no
edges at all.

## The map is a card, not a node

The map issue was a node of its own, type `map`, connected to every ticket, because every ticket
belongs to it. On a real map that containment outnumbers the real dependencies: 17 lines saying
"belongs to this map", which is true of every box on the screen and therefore says nothing. It is
drawn as a card above the columns instead, with no column of its own and no wires, so the columns
start at the first ticket and the picture is only the dependencies. The status counts in the header
skip the map, which is never ready, claimed, blocked or done.

## Fitting and clipping

- The panel input carries the width, not the height, and setup runs before the renderer has
  measured the terminal. The panel therefore takes its row count from the renderer, re-read on a
  resize and on every repaint, which is what makes a fullscreen map cover the screen instead of
  stopping at a guessed 30 rows.
- Every box of a map has the same width. It comes from the widest top border (`✓ #16: prototype`),
  from two lines of an average name of the map, and from the zoom: the floor is the larger of the
  first two, and each zoom step adds six columns. A name longer than the width makes its own box
  taller, a row per line, and no name is ever cut.
- The gap between columns is travel, not style: it stays as narrow as its lanes and the exit
  reference allow, holding one lane per edge that crosses it and the `#id▸` the source writes. Each
  gap is sized on its own, so a column that unblocks one ticket sits closer to its neighbour than
  one that unblocks six: the columns keep their order and their edges, and only the distance
  between them differs.
- A map wider or taller than the panel is not squeezed to fit: it pans, and the header
  marks the sides where the rest of it continues (`▲▼◄►` beside the zoom factor).
- Rows are dealt the same way: the stack of boxes in the tallest column sets the height, the gaps
  grow by a row or two when the panel has room, and the graph is centred in what is left.
- An edge that skips layers crosses the columns in between at the rows they leave empty, so no box is
  ever pierced and the wire takes the shortest route the boxes allow.
- The overview centres on the selection and clamps its offset, so a graph wider than the panel pans
  with the cursor instead of being cut at the left edge.
- An arrow key walks the map as it is drawn: the block on that side of the selection wins, a block in
  the same row or column beats a diagonal one that starts closer, and an empty side leaves the
  selection where it is rather than wrapping to the far end of the map.
- The header is the title and the view state: the sides the map continues on and the zoom factor.
  Counts left it because the card already names every state and a second key across the top competed
  with the map for the first thing the eye lands on.
- The key is a small card in the bottom-right corner, one state per row, drawn last so it sits on top
  of the map. Each row copies the block it names: the mark takes the colour the map paints that mark,
  and the word takes the colour of the block's frame, so a finished ticket reads as quietly here as on
  the map. Selection has no mark of its own, so its row is the word alone in the accent. The card
  never touches the footer, keeps a clear row under the header, and a short panel drops
  the `selected` and `map` rows before it drops a status, then drops the card entirely rather than
  squeeze the map. A check that reads the map must skip the card's cells: the map is pannable, so a
  ticket behind the card is off the visible map rather than truncated. Warnings share the warning row
  to the left of the card.
- Boxes erase their own interior before their title is drawn, which is what keeps edges from showing
  through a node (the quirk recorded in #2).

## Left for the ticket that owns it

- The glyph vocabulary is settled in [#6](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/6);
  the zoom levels now decide between a glyph and a titled box.
- Real data instead of the synthetic map: [#4](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/4)
  settled the source layer, the fetcher is not written yet.
- Keys, focus and refresh: [#7](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/7).
