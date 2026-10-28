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
| `src/render.ts` | Cell grid with box-drawing merge, the overview, the detail view. Pure strings out. |
| `scripts/prototype.ts` | A synthetic 40-ticket map, rendered at 80×30, 150×45 and 62×24. |

Both modules are renderer-agnostic on purpose: the TUI layer from the #2 sketch writes the same
cell grid into `OptimizedBuffer` through `renderBefore`, so the layout can be checked in a terminal
before any plugin is installed.

## Algorithm

**Layering.** Longest path from the sources: a ticket's layer is one more than its deepest blocker.
Cycles and blockers that are not in the set produce a warning line instead of a hang, which matters
because a wrong map must not freeze the renderer.

**Ordering.** Barycenter within each layer: sort by the mean row of the neighbours in the previous
layer, reindex, then sweep from the last layer back using successors, alternating four times. Ties
keep their previous order, so the picture is stable between refreshes instead of reshuffling on
every redraw.

**Edge routing.** Edges leave the right side of a node and enter the left side of its dependent.
Each inter-layer gap holds a few vertical lanes; edges are assigned to lanes in target-row order,
which keeps lanes from crossing each other inside the gap. Cells hold a bitmask of the lines passing
through them and render as the matching glyph (`┼`, `├`, `─`, …), so crossings and junctions appear
without special cases.

**Two views.**

- *Overview*: one glyph per ticket, columns are dependency depth. `●` frontier, `◐` claimed,
  `○` blocked, `×` closed, `▣` selected.
- *Detail*: the selected ticket in the middle, its blockers on the left, its dependents on the right,
  three columns of boxes joined by a bus, with `+N more` when the column overflows.

## What the frames show, and what failed

The first attempt drew every edge in the overview. At 40 tickets and about 55 edges the result was a
hairball: lanes merged into `┼┼` clusters, long horizontal runs passed through the rows of unrelated
nodes, and the picture stopped answering "how is it wired" while also obscuring "what can I take
now". Dropping closed-to-closed edges and then all edges touching a closed ticket helped, but the
remaining open subgraph was still dense.

What worked was separating the two questions:

- the **overview** keeps the shape (depth columns, status glyphs) and draws **only the selected
  ticket's own edges**; selection changes the wiring on screen;
- the **detail** view draws the full local neighbourhood at readable size.

This is a deliberate reduction of the "full pan/zoom node-link graph" idea. The measurement behind it
is in the frames: a 40-node map with every edge does not fit a 80×30 panel at a legible density, and
the panel is where the map is looked at most of the time. Pan/zoom can still be added on top of the
overview later without changing the layout engine.

## Fitting and clipping

- Height is not given by the panel input; the renderer takes it from the renderable after layout and
  clips rows against it, because `renderBefore` drawing is not clipped by the host.
- The overview centres on the selection and clamps its offset, so a graph wider than the panel pans
  with the cursor instead of being cut at the left edge.
- The header degrades: full status counts at 96+ columns, compact counts below that, and the title is
  clipped to whatever room is left.
- Boxes erase their own interior before their title is drawn, which is what keeps edges from showing
  through a node (the quirk recorded in #2).

## Left for the ticket that owns it

- Node contents at each zoom level, the glyph vocabulary, and whether the type letter belongs in the
  title: [#6](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/6).
- Real data instead of the synthetic map: [#4](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/4)
  settled the source layer, the fetcher is not written yet.
- Keys, focus and refresh: [#7](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/7).
