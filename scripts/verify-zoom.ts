/**
 * Checks the wheel zoom without a TUI:
 * - one notch moves along the fixed steps and stops at the ends;
 * - the single map keeps every ticket at every zoom and moves from marks to boxes as it
 *   zooms in;
 * - the hits name the cells the map draws, and the pointer's ticket stays put.
 */

import { cellsOf, frontierOf, layoutGraph, shortId, GLYPH_LAYOUT, type LayoutEdge, type Ticket } from "../src/layout.ts";
import { panToPin, pinAt, pinnedCell } from "../src/cursor.ts";
import { scalePan } from "../src/pan.ts";
import { inLegend, paintMap, type Painting, type ViewOptions } from "../src/render.ts";
import { displayWidth } from "../src/width.ts";
import { mapFrame } from "./frame.ts";
import { compensation, zoomAt } from "../src/view.ts";
import { ZOOM_STEPS, clampZoom, formatZoom, isDefaultZoom, spaced, stepZoom } from "../src/zoom.ts";

const tickets: Ticket[] = [
  { id: "t1", title: "Map source layer", type: "grilling", status: "closed", blockedBy: [] },
  { id: "t2", title: "Graph layout", type: "prototype", status: "open", blockedBy: ["t1"] },
  { id: "t3", title: "Node contents", type: "grilling", status: "open", blockedBy: ["t2"] },
  { id: "t4", title: "Refreshing", type: "grilling", status: "open", blockedBy: ["t2"] },
  { id: "t5", title: "Vertical slice", type: "task", status: "open", blockedBy: ["t3", "t4"] },
];

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

/** One painting per view: the frame and the geometry every assertion of that view read. */
const painted = (options: ViewOptions) => {
  const painting = paintMap(tickets, options);
  return { painting, frame: mapFrame(painting), hits: painting.hits };
};

// Steps and ends.
check(`a notch in from 1 lands on ${ZOOM_STEPS[3]} (got ${stepZoom(1, 1)})`, stepZoom(1, 1) === ZOOM_STEPS[3]);
check(`a notch out from 1 lands on ${ZOOM_STEPS[1]} (got ${stepZoom(1, -1)})`, stepZoom(1, -1) === ZOOM_STEPS[1]);
check(`zooming in at the top stays there (got ${stepZoom(3, 1)})`, stepZoom(3, 1) === 3);
check(`zooming out at the bottom stays there (got ${stepZoom(0.5, -1)})`, stepZoom(0.5, -1) === 0.5);
check(`a wheel that reports no delta keeps the zoom (got ${stepZoom(2, 0)})`, stepZoom(2, 0) === 2);
check(`a broken zoom falls back to 1 (got ${clampZoom(Number.NaN)})`, clampZoom(Number.NaN) === 1);
check(`formatZoom keeps the steps short (got ${formatZoom(1.5)}, ${formatZoom(0.75)})`, formatZoom(1.5) === "1.5x" && formatZoom(0.75) === "0.75x");
check(`the default zoom is not labelled (got ${isDefaultZoom(1)})`, isDefaultZoom(1) && !isDefaultZoom(2));
check(`spacing scales and keeps a floor (got ${spaced(10, 2)}, ${spaced(1, 0.5, 1)})`, spaced(10, 2) === 20 && spaced(1, 0.5, 1) === 1);

const selected = [...frontierOf(tickets)][0] ?? "t1";
const options = { width: 160, height: 30, title: "zoom check", selected };

/** Rows between the header and the two chrome lines, where the map lives. */
const mapRows = (frame: string) => frame.split("\n").slice(2, -2);
const at = (frame: string, x: number, y: number) => frame.split("\n")[y]?.[x] ?? " ";
/**
 * Marks on the ticket cells. A mark sits on the cell of a glyph and on the top border of a
 * box, two cells in. The frame also carries the legend, which uses the same marks, so
 * counting every mark in a row would count the key as tickets.
 */
const mapGlyphs = (frame: string, hits: readonly { x: number; y: number }[]) =>
  hits.filter((hit) => /[●○◐✓✗]/.test(at(frame, hit.x, hit.y)) || /[●○◐✓✗]/.test(at(frame, hit.x + 2, hit.y)))
    .length;
/** The right edge the map reaches, ignoring the legend that sits in the corner. */
const widest = (hits: readonly { x: number; w: number }[]) => Math.max(...hits.map((hit) => hit.x + hit.w));

/** Where a glyph-level edge's arrowhead belongs: the target's port cell, moved into panel cells. */
function visibleArrowEdges(painting: Painting): { edge: LayoutEdge; x: number; y: number }[] {
  const visible: { edge: LayoutEdge; x: number; y: number }[] = [];
  for (const edge of painting.layout.edges) {
    const port = edge.points[edge.points.length - 1]!;
    const x = port.x + painting.dx;
    const y = port.y + painting.dy;
    if (x < 0 || x >= painting.options.width || y < 2 || y >= 2 + painting.area) continue;
    if (inLegend(painting, x, y)) continue;
    visible.push({ edge, x, y });
  }
  return visible;
}

/** The role an edge takes: the selected ticket's own edges burn in the selection's colour. */
function arrowRole(edge: LayoutEdge, selected: string): "focus" | "edge" {
  return edge.from === selected || edge.to === selected ? "focus" : "edge";
}

/** Visible mark-level edges that do not end in an arrowhead of their role. */
function missingGlyphArrows(paintings: readonly Painting[]): string[] {
  const missing: string[] = [];
  for (const painting of paintings) {
    for (const { edge, x, y } of visibleArrowEdges(painting)) {
      const want = arrowRole(edge, painting.options.selected);
      const cell = painting.cells[y]?.[x] ?? " ";
      const role = painting.roles[y]?.[x] ?? "none";
      if (cell !== "▸" || role !== want) {
        missing.push(`${edge.from}>${edge.to}@${x},${y} ${cell}/${role} want ▸/${want}`);
      }
    }
  }
  return missing;
}

/** Mark-level tickets whose mark or id was painted over. */
function brokenTicketMarks(paintings: readonly Painting[]): string[] {
  const broken: string[] = [];
  for (const painting of paintings) {
    for (const hit of painting.hits) {
      const card = painting.legend;
      if (hit.y < 2 || hit.y >= 2 + painting.area || hit.x < 0 || hit.x + hit.w > painting.options.width) continue;
      if (inLegend(painting, hit.x, hit.y)) continue;
      if (card && hit.x < card.x + card.width && hit.x + hit.w > card.x && hit.y < card.y + card.height && hit.y + hit.h > card.y) continue;
      const mark = painting.cells[hit.y]?.[hit.x] ?? " ";
      const row = painting.cells[hit.y]?.slice(hit.x, hit.x + hit.w).join("") ?? "";
      if (!/[●○◐✓✗◆]/.test(mark)) broken.push(`${hit.id} mark@${hit.x},${hit.y}=${JSON.stringify(mark)}`);
      if (!row.includes(shortId(hit.id))) broken.push(`${hit.id} id lost@${hit.x},${hit.y}`);
    }
  }
  return broken;
}

/** Visible glyph-level ports that another wire crosses perpendicularly, so a junction glyph belongs there. */
function crossingPorts(painting: Painting): { edge: LayoutEdge; x: number; y: number }[] {
  const traces = painting.layout.edges.map((edge) => ({ edge, trace: cellsOf(edge.points) }));
  const crossings: { edge: LayoutEdge; x: number; y: number }[] = [];
  for (const { edge, trace } of traces) {
    const port = edge.points[edge.points.length - 1]!;
    const key = `${port.x},${port.y}`;
    const own = trace.get(key);
    if (!own) continue;
    const crossed = traces.some(({ edge: other, trace: theirs }) => {
      if (other === edge) return false;
      const use = theirs.get(key);
      return use !== undefined && ((own.h && use.v) || (own.v && use.h));
    });
    if (!crossed) continue;
    const x = port.x + painting.dx;
    const y = port.y + painting.dy;
    if (x < 0 || x >= painting.options.width || y < 2 || y >= 2 + painting.area) continue;
    if (inLegend(painting, x, y)) continue;
    crossings.push({ edge, x, y });
  }
  return crossings;
}

const plain = painted(options);
const unzoomed = painted({ ...options, zoom: 1 });
check("zoom 1 draws the same frame as no zoom at all", plain.frame === unzoomed.frame);

const glyphFrames = [0.5, 0.75].map((zoom) => ({ zoom, ...painted({ ...options, zoom }) }));
check(
  `the glyph levels carry all ${tickets.length} tickets (got ${glyphFrames.map((entry) => mapGlyphs(entry.frame, entry.hits)).join(", ")})`,
  glyphFrames.every((entry) => mapGlyphs(entry.frame, entry.hits) === tickets.length),
);
check(
  "the glyph levels draw marks, not boxes",
  glyphFrames.every((entry) =>
    entry.hits.every((hit) => /[●○◐✓✗]/.test(at(entry.frame, hit.x, hit.y))),
  ),
);
const blankGlyphRows: string[] = [];
for (const { frame, hits } of glyphFrames) {
  const rows = frame.split("\n");
  for (const hit of hits) {
    for (let y = hit.y; y < hit.y + hit.h; y++) {
      const cells = rows[y]?.slice(hit.x, hit.x + hit.w) ?? "";
      if (!cells.includes(shortId(hit.id)) || !/[●○◐✓✗◆] /.test(cells)) blankGlyphRows.push(`${hit.id}@${hit.x},${y}`);
    }
  }
}
check(
  `every glyph port row shows the ticket label (${blankGlyphRows.slice(0, 3).join(", ") || "none"})`,
  blankGlyphRows.length === 0,
);
check(
  "the glyph levels draw their arrows",
  glyphFrames.every((entry) => /▸/.test(mapRows(entry.frame).join(""))),
);

// At the glyph levels a wire touches the ticket it leads to: the arrowhead sits in the
// port cell just before the ticket's glyph block, never one cell short or in empty space.
const loose: string[] = [];
for (const { frame, hits } of glyphFrames) {
  mapRows(frame).forEach((row, index) => {
    const y = index + 2;
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== "▸") continue;
      const touches = hits.some((hit) => x + 1 === hit.x && y >= hit.y && y < hit.y + hit.h);
      if (!touches) loose.push(`${y}:${x}`);
    }
  });
}
check(`every glyph arrow touches its ticket (${loose.slice(0, 3).join(", ") || "none"})`, loose.length === 0);

// Every visible routed edge at the mark levels ends in an arrowhead of its role in the
// target port cell, whether the wire arrives from the left or descends vertically. The
// check reads the painted cells and roles through the painting and its layout.
const glyphMisses = missingGlyphArrows(glyphFrames.map((entry) => entry.painting));
check(
  `every visible glyph edge has its arrowhead in its role colour (${glyphMisses.slice(0, 3).join("; ") || "none"})`,
  glyphMisses.length === 0,
);

// The audit's reproduction: two blockers enter one ticket and one wire descends vertically
// into the second port cell. Both entries carry an arrowhead at both mark zooms.
const fourTickets: Ticket[] = [
  { id: "gh:1", title: "Map", type: "map", status: "open", blockedBy: [] },
  { id: "gh:100", title: "Ticket 0", type: "research", status: "open", blockedBy: [] },
  { id: "gh:101", title: "Ticket 1", type: "grilling", status: "open", blockedBy: [] },
  { id: "gh:102", title: "Ticket 2", type: "task", status: "open", blockedBy: ["gh:100", "gh:101"] },
  { id: "gh:103", title: "Ticket 3", type: "research", status: "open", blockedBy: ["gh:100", "gh:101"] },
];
const fourPaintings = [0.5, 0.75].map((zoom) =>
  paintMap(fourTickets, { width: 120, height: 30, title: "small", selected: "gh:100", zoom }),
);
const fourEntries = fourPaintings.map((painting) => {
  const incoming = painting.layout.edges.filter((edge) => edge.to === "gh:102");
  return incoming.map((edge) => {
    const port = edge.points[edge.points.length - 1]!;
    const x = port.x + painting.dx;
    const y = port.y + painting.dy;
    return {
      edge,
      x,
      y,
      cell: painting.cells[y]?.[x] ?? " ",
      role: painting.roles[y]?.[x] ?? "none",
      want: arrowRole(edge, "gh:100"),
      vertical: edge.points[edge.points.length - 2]!.x === port.x,
    };
  });
});
const fourMissing = fourEntries.flatMap((entries) =>
  entries
    .filter((entry) => entry.cell !== "▸" || entry.role !== entry.want)
    .map((entry) => `${entry.edge.from}>gh:102@${entry.x},${entry.y} ${entry.cell}/${entry.role} want ▸/${entry.want}`),
);
check(
  `the four-ticket reproduction draws an arrowhead on both entries into the blocked ticket (${fourMissing.slice(0, 3).join("; ") || "none"})`,
  fourEntries.every((entries) => entries.length === 2) && fourMissing.length === 0,
);
check(
  "the four-ticket reproduction still has a wire entering the port vertically",
  fourEntries.some((entries) => entries.some((entry) => entry.vertical)),
);
const fourMisses = missingGlyphArrows(fourPaintings);
check(
  `every visible edge of the four-ticket reproduction has its arrowhead (${fourMisses.slice(0, 3).join("; ") || "none"})`,
  fourMisses.length === 0,
);

// A deterministic sampled dense map with vertical entries must miss no arrowhead at either
// mark zoom.
function sampledDenseGraph(seed: number, count: number, density: number): Ticket[] {
  let state = seed;
  const rnd = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const types: Ticket["type"][] = ["research", "prototype", "grilling", "task"];
  const out: Ticket[] = [{ id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] }];
  for (let i = 0; i < count; i++) {
    const blockedBy: string[] = [];
    for (let j = 0; j < i; j++) if (rnd() < density) blockedBy.push(`gh:${100 + j}`);
    out.push({
      id: `gh:${100 + i}`,
      title: `Ticket ${i} with a title`,
      type: types[Math.floor(rnd() * types.length)]!,
      status: "open",
      blockedBy,
    });
  }
  return out;
}
const denseMap = sampledDenseGraph(159, 12, 0.35);
const densePaintings = [0.5, 0.75].map((zoom) =>
  paintMap(denseMap, { width: 400, height: 60, title: "dense sample", selected: "gh:100", zoom }),
);
const denseVisible = densePaintings.reduce((sum, painting) => sum + visibleArrowEdges(painting).length, 0);
const denseMissed = missingGlyphArrows(densePaintings);
check(
  `the sampled dense map reports zero missing arrowheads at 0.5x and 0.75x (${denseVisible} visible edges, ${denseMissed.slice(0, 3).join("; ") || "none"})`,
  denseVisible >= 20 && denseMissed.length === 0,
);

// A port cell a wire crosses perpendicularly holds a junction glyph; an arrowhead must not
// replace it, because the crossing wire would be cut.
const junctionPaintings = [0.5, 0.75].map((zoom) =>
  paintMap(sampledDenseGraph(268, 9, 0.4), { width: 160, height: 50, title: "junction sample", selected: "gh:100", zoom }),
);
const junctionPorts = junctionPaintings.flatMap((painting) =>
  crossingPorts(painting).map(({ edge, x, y }) => ({
    edge,
    x,
    y,
    cell: painting.cells[y]?.[x] ?? " ",
  })),
);
check(
  `a junction at a mark port cell keeps its glyph instead of taking an arrowhead (${junctionPorts.map((entry) => `${entry.edge.from}>${entry.edge.to}@${entry.x},${entry.y}=${entry.cell}`).join(", ") || "none"})`,
  junctionPorts.length > 0 && junctionPorts.every((entry) => /[├┤┬┴┼]/.test(entry.cell)),
);

// Every mark-level painting keeps each visible ticket's mark and id, and no arrowhead lands
// inside a ticket's rectangle.
const glyphPaintings = [
  ...glyphFrames.map((entry) => entry.painting),
  ...fourPaintings,
  ...densePaintings,
  ...junctionPaintings,
];
const brokenMarks = brokenTicketMarks(glyphPaintings);
check(
  `mark-level arrowheads leave every ticket mark and id intact (${brokenMarks.slice(0, 3).join("; ") || "none"})`,
  brokenMarks.length === 0,
);
const arrowOnTicket: string[] = [];
for (const painting of glyphPaintings) {
  for (const { edge, x, y } of visibleArrowEdges(painting)) {
    const hit = painting.hits.find((candidate) => x >= candidate.x && x < candidate.x + candidate.w && y >= candidate.y && y < candidate.y + candidate.h);
    if (hit) arrowOnTicket.push(`${edge.to}@${x},${y} in ${hit.id}`);
  }
}
check(
  `glyph arrowheads never land on a ticket mark or id (${arrowOnTicket.slice(0, 3).join("; ") || "none"})`,
  arrowOnTicket.length === 0,
);

check(
  `each glyph step tightens (${glyphFrames.map((entry) => widest(entry.hits)).join(" > ")})`,
  widest(glyphFrames[0]!.hits) < widest(glyphFrames[1]!.hits),
);

// A panel wide enough for the whole boxed map, so the checks see every ticket
// instead of the part that the selected-ticket centring happens to show.
const wide = { ...options, width: 400 };
const boxed = [1.5, 2, 3].map((zoom) => ({ zoom, ...painted({ ...wide, zoom }) }));
const titleOf = (id: string) => tickets.find((ticket) => ticket.id === id)!.title;
const bodyOf = (frame: string, box: { x: number; y: number; w: number; h: number }) =>
  Array.from({ length: box.h - 2 }, (_, index) => frame.split("\n")[box.y + 1 + index] ?? "")
    .map((row) => row.slice(box.x + 1, box.x + box.w - 1).trim())
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

// Below 1x the mark level draws one glyph per ticket; from 1x the box level draws boxes.
// At 1x a box map writes every name whole and no name is ever cut — a long one takes more
// rows instead.
const boxedAtOne = painted({ ...options, zoom: 1 });
check("the box level at 1x draws boxes, not glyphs", /[┌╔]/.test(boxedAtOne.frame));
check(
  `the box level at 1x writes every name whole (got "${boxedAtOne.hits.map((hit) => bodyOf(boxedAtOne.frame, hit)).join(" | ")}")`,
  boxedAtOne.hits.every((hit) => bodyOf(boxedAtOne.frame, hit) === titleOf(hit.id)),
);
check("no box cuts a name", !boxedAtOne.hits.some((hit) => bodyOf(boxedAtOne.frame, hit).includes("…")));
const boxedAtTwo = boxed[1]!.hits;
check(
  `the box level at 1x is narrower than at 2x (${Math.max(...boxedAtOne.hits.map((hit) => hit.x + hit.w))} < ${Math.max(...boxedAtTwo.map((hit) => hit.x + hit.w))})`,
  Math.max(...boxedAtOne.hits.map((hit) => hit.x + hit.w)) < Math.max(...boxedAtTwo.map((hit) => hit.x + hit.w)),
);
check(
  "the box levels show titles inside frames",
  boxed.every((entry) => entry.frame.includes("┌") && entry.frame.includes("Vertical") && entry.frame.includes("slice")),
);
check(
  `the box levels carry all ${tickets.length} tickets (got ${boxed.map((entry) => mapGlyphs(entry.frame, entry.hits)).join(", ")})`,
  boxed.every((entry) => mapGlyphs(entry.frame, entry.hits) === tickets.length),
);
check(
  "the box levels write every name in its body",
  boxed.every((entry) => entry.hits.every((hit) => bodyOf(entry.frame, hit) === titleOf(hit.id))),
);

// No panel size and no zoom may cut a name: the box takes the rows it needs instead.
const cut: string[] = [];
for (const width of [60, 80, 120, 220]) {
  for (const height of [20, 30, 50]) {
    for (const zoom of [1, 1.5, 3]) {
      const { frame, hits, painting } = painted({ width, height, title: "name check", selected, zoom });
      const card = painting.legend;
      for (const hit of hits) {
        // Only a box the panel shows whole can be read: a cropped box is a viewport
        // question, not a name question. The legend card covers its corner, so a box it
        // touches is cropped too.
        if (hit.y < 2 || hit.y + hit.h > height - 2 || hit.x < 0 || hit.x + hit.w > width) continue;
        if (card && hit.x < card.x + card.width && hit.x + hit.w > card.x && hit.y < card.y + card.height) continue;
        const body = bodyOf(frame, hit);
        if (!body.includes(titleOf(hit.id))) cut.push(`${width}x${height}@${zoom} ${hit.id} "${body}"`);
      }
    }
  }
}
check(`no panel size cuts a name (${cut.slice(0, 2).join(", ") || "none"})`, cut.length === 0);

// One width for every box of a map, chosen so an average name takes two lines; a name
// past that does not widen the boxes, it makes its own box taller.
const widths = new Set(boxedAtTwo.map((hit) => hit.w));
const boxWidth = [...widths][0]!;
check(`every box of a map has one width (got ${[...widths].join(", ")})`, widths.size === 1);
check("every step renders without throwing", [...glyphFrames, ...boxed].every((entry) => entry.frame.length > 0));

const meanTitle = Math.round(tickets.reduce((sum, ticket) => sum + displayWidth(ticket.title), 0) / tickets.length);
const baseWidth = Math.min(...painted({ ...wide, zoom: 1 }).hits.map((hit) => hit.w));
// Paint a single ticket whose name is as wide as the average name of the map: the
// narrowest box must hold it in two body lines. Reading the painted box's height tests
// the sizing rule through the renderer instead of repeating its formula.
const averageName: Ticket = { id: "t1", title: "a".repeat(meanTitle), type: "task", status: "open", blockedBy: [] };
const averageBox = paintMap([averageName], { width: 120, height: 20, title: "width check", selected: "t1", zoom: 1 }).hits[0]!;
check(
  `the narrowest box holds an average name in two lines (${meanTitle} columns in a ${baseWidth}-wide box; average box ${averageBox.w} wide, ${averageBox.h} rows high)`,
  averageBox.h <= 4 && averageBox.w <= baseWidth,
);

const twoLines: Ticket[] = [
  { id: "t1", title: "A name of thirty characters ok!!", type: "task", status: "open", blockedBy: [] },
];
const twoLineOptions = { width: 120, height: 20, title: "width check", selected: "t1", zoom: 2 };
check(
  `a name of thirty characters takes two lines or fewer (${displayWidth(twoLines[0]!.title)} columns in a ${boxWidth}-wide box)`,
  paintMap(twoLines, twoLineOptions).hits[0]!.h <= 4,
);

const mixed: Ticket[] = [
  { id: "t1", title: "Short name", type: "task", status: "open", blockedBy: [] },
  { id: "t2", title: "Short name again", type: "task", status: "open", blockedBy: ["t1"] },
  { id: "t3", title: "Short third", type: "task", status: "open", blockedBy: ["t1"] },
  {
    id: "t4",
    title: "A much longer name that has to wrap over several lines in the same box width",
    type: "task",
    status: "open",
    blockedBy: ["t2"],
  },
];
const mixedOptions = { width: 120, height: 30, title: "height check", selected: "t1", zoom: 2 };
const mixedHits = new Map(paintMap(mixed, mixedOptions).hits.map((hit) => [hit.id, hit]));
check(
  `a long name gets a taller box (${mixedHits.get("t1")?.h} vs ${mixedHits.get("t4")?.h})`,
  (mixedHits.get("t4")?.h ?? 0) > (mixedHits.get("t1")?.h ?? 0),
);
check(
  "boxes of one map share a width",
  new Set([...mixedHits.values()].map((hit) => hit.w)).size === 1,
);
check(
  `a long name does not widen the box (${mixedHits.get("t4")?.w} columns)`,
  mixedHits.get("t4")?.w === mixedHits.get("t1")?.w,
);

// A map larger than the panel is not squeezed to fit: the boxes keep their width and
// the header marks the sides where the rest of the map continues.
const small = painted({ width: 60, height: 20, title: "cut check", selected, zoom: 2 });
const smallHeader = small.frame.split("\n")[0] ?? "";
check(`a narrow panel keeps the box width (${Math.max(...small.hits.map((hit) => hit.w))})`, small.hits.every((hit) => hit.w === boxWidth));
check(`a map larger than the panel marks the cut sides (got ${smallHeader.match(/[▲▼◄►]+/)?.[0] ?? "none"})`, /[▲▼◄►]/.test(smallHeader));
const roomy = painted({ width: 400, height: 60, title: "cut check", selected, zoom: 2 });
check("a map that fits marks nothing", !/[▲▼◄►]/.test(roomy.frame.split("\n")[0] ?? ""));

// The state mark, id and type sit on the top border, the name wraps in the body and the
// bottom border carries no text, so nothing a box says is cut at its frame.
const longName = "A name long enough that one line cannot hold it";
const single: Ticket[] = [{ id: "t1", title: longName, type: "task", status: "open", blockedBy: [] }];
const wrapOptions = { width: 60, height: 20, title: "wrap check", selected: "t1", zoom: 2 };
const wrapped = paintMap(single, wrapOptions);
const wrappedFrame = mapFrame(wrapped);
const wrappedBox = wrapped.hits[0]!;
const wrappedRows = wrappedFrame.split("\n");
const bodyText = Array.from({ length: wrappedBox.h - 2 }, (_, index) => wrappedRows[wrappedBox.y + 1 + index] ?? "")
  .map((row) => row.slice(wrappedBox.x + 1, wrappedBox.x + wrappedBox.w - 1).trim())
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();
check(`a long name is written whole in the body (got "${bodyText}")`, bodyText === longName);
check(`the box grew a row for the wrapped name (got ${wrappedBox.h})`, wrappedBox.h > 3);
const topBorder = wrappedRows[wrappedBox.y] ?? "";
check(`the top border reads state, id and type (got "${topBorder.trim()}")`, /^.*[●○◐✓✗] t1: task/.test(topBorder));
check("the bottom border carries no text", !(wrappedRows[wrappedBox.y + wrappedBox.h - 1] ?? "").includes("t1"));

// Two blockers never share one arrow, and a dependency that skips a column is written
// at the entry rather than drawn as a wire around the column it does not touch.
const ladder: Ticket[] = [
  { id: "a", title: "First", type: "task", status: "open", blockedBy: [] },
  { id: "b", title: "Second", type: "task", status: "open", blockedBy: ["a"] },
  { id: "c", title: "Third", type: "task", status: "open", blockedBy: ["b"] },
  { id: "d", title: "Fourth", type: "task", status: "open", blockedBy: ["a", "b", "c"] },
];
const ladderOptions = { width: 160, height: 40, title: "edge check", selected: "d", zoom: 2 };
const ladderPainting = paintMap(ladder, ladderOptions);
const ladderHits = new Map(ladderPainting.hits.map((hit) => [hit.id, hit]));
const ladderRows = mapFrame(ladderPainting).split("\n");
const dBox = ladderHits.get("d")!;
const entries = Array.from({ length: 3 }, (_, index) => ladderRows[dBox.y + 1 + index] ?? "");
check(`a box with three blockers grows a row for each (got ${dBox.h} rows)`, dBox.h >= 5);
check(
  "each blocker gets its own arrow",
  entries.every((row) => row.slice(0, dBox.x).trimEnd().endsWith("▸")),
);
// A dependency that skips a column used to be a label at its entry. It is a wire now: it
// leaves its box, crosses above the columns on a bus row, and drops into the target, so
// no box is pierced on the way.
const ladderFrame = ladderRows.join("\n");
const wireGlyph = /[─│┼┬┴├┤┌┐└┘▸]/;
const pierced: string[] = [];
for (const hit of ladderHits.values()) {
  for (let y = hit.y + 1; y < hit.y + hit.h - 1; y++) {
    for (let x = hit.x + 1; x < hit.x + hit.w - 1; x++) {
      const glyph = at(ladderFrame, x, y);
      if (wireGlyph.test(glyph)) pierced.push(`${hit.id} ${glyph}@${x},${y}`);
    }
  }
}
check(
  `a long edge never crosses a box (${pierced.slice(0, 3).join(", ") || "none"})`,
  pierced.length === 0,
);

// A long edge takes the short way when the boxes leave one: it turns at the free row
// nearest its two ends, not at the first row of the map it can find. The boxes are tall
// enough for one row per port, which is what a box map always gives them.
const shortRoute: Ticket[] = [
  { id: "a", title: "A", type: "task", status: "open", blockedBy: [] },
  { id: "b", title: "B", type: "task", status: "open", blockedBy: ["a"] },
  { id: "c", title: "C", type: "task", status: "open", blockedBy: ["a"] },
  { id: "d", title: "D", type: "task", status: "open", blockedBy: ["a", "b"] },
];
const routed = layoutGraph(shortRoute, { nodeW: 10, nodeH: 5, rowGap: 2, minColGap: 10, bordered: true });
const jumpEdge = routed.edges.find((edge) => edge.jump)!;
const jumpOut = jumpEdge.points[0]!;
const jumpIn = jumpEdge.points[jumpEdge.points.length - 1]!;
const occupiedByBoxes = (y: number) =>
  [...routed.byId.values()].some((node) => node.layer === 1 && y >= node.y && y < node.y + node.h);
const freeRows = Array.from({ length: routed.height }, (_, y) => y).filter((y) => !occupiedByBoxes(y));
const middle = (jumpOut.y + jumpIn.y) / 2;
const nearest = [...freeRows].sort((one, two) => Math.abs(one - middle) - Math.abs(two - middle) || one - two)[0];
const corridor = jumpEdge.points[2]!.y;
check(
  `a long edge turns at the nearest free row (got ${corridor}, nearest ${nearest})`,
  !!jumpEdge && freeRows.length > 0 && corridor === nearest,
);

// The other end of every dependency states its target too, so a reader can tell what a
// box leads to without following a wire through a column of crossings. A jump has no
// wire at all, and its source keeps the reference for the same reason.
const aBox = ladderHits.get("a")!;
const exits = Array.from({ length: aBox.h }, (_, index) =>
  (ladderRows[aBox.y + index] ?? "").slice(aBox.x + aBox.w, aBox.x + aBox.w + 6),
);
check(
  `a box names the tickets it leads to (got "${exits.map((text) => text.trim()).filter(Boolean).join(" ")}")`,
  exits.some((text) => text.startsWith("b▸")) && exits.some((text) => text.startsWith("d▸")),
);

// A boxed map fills the panel it is given: every column inside the width, and the
// boxes spread over the height instead of crowding the header.
const panel = { width: 160, height: 40, title: "fill check", selected };
const panelHits = paintMap(tickets, { ...panel, zoom: 2 }).hits;
check(
  `the boxes stay inside a panel-width map (${Math.max(...panelHits.map((hit) => hit.x + hit.w))} <= ${panel.width})`,
  panelHits.every((hit) => hit.x >= 0 && hit.x + hit.w <= panel.width),
);
check(
  `the map sits centred in the panel (${Math.min(...panelHits.map((hit) => hit.y))} rows above, ${panel.height - Math.max(...panelHits.map((hit) => hit.y + hit.h))} below)`,
  Math.abs(Math.min(...panelHits.map((hit) => hit.y)) - (panel.height - Math.max(...panelHits.map((hit) => hit.y + hit.h)))) <= 4,
);

// The map is the single root: one ◆ above the map rows, every ticket to its right.
const rooted: Ticket[] = [
  { id: "gh:1", title: "Map", type: "map", status: "open", blockedBy: [] },
  ...tickets,
];
const roots = (frame: string) => (mapRows(frame).join("").match(/◆/g) ?? []).length;
const rootedPainting = paintMap(rooted, options);
const rootedFrame = mapFrame(rootedPainting);
check(`the map is the only root (got ${roots(rootedFrame)})`, roots(rootedFrame) === 1);
const rootedLayout = layoutGraph(rooted, GLYPH_LAYOUT);
const rootNode = rootedLayout.byId.get("gh:1")!;
check(
  "every ticket sits under the map card",
  rootedLayout.nodes.filter((node) => node.id !== "gh:1").every((node) => node.y >= rootNode.y + rootNode.h),
);
check(
  "the map card costs no column",
  Math.min(...rootedLayout.nodes.filter((node) => node.id !== "gh:1").map((node) => node.x)) === 0,
);

// Zoom-to-cursor: the hits have to name the cells the map actually draws, or the
// wheel pins a ticket that is not under the pointer.
const glyphPainting = glyphFrames[0]!.painting;
check(`the map reports one target per ticket (got ${glyphPainting.hits.length})`, glyphPainting.hits.length === tickets.length);
check(
  "every glyph target sits on its glyph",
  glyphPainting.hits.every((hit) => /[●○◐✓✗]/.test(at(glyphFrames[0]!.frame, hit.x, hit.y))),
);
check(
  "the mark level also names the ticket",
  glyphPainting.hits.every((hit) =>
    (glyphFrames[0]!.frame.split("\n")[hit.y] ?? "").slice(hit.x, hit.x + hit.w).includes(hit.id),
  ),
);

const boxHits = boxed[1]!.hits;
check(
  "every box target sits on a frame corner",
  boxHits.every((hit) => /[┌╔]/.test(at(boxed[1]!.frame, hit.x, hit.y))),
);

// A click selects the block it lands inside and nothing when it lands between blocks:
// the same rectangles the wheel uses, read as "inside" rather than "nearest".
const clickedBox = boxHits[0]!;
const insideBox = pinAt(boxHits, clickedBox.x + 2, clickedBox.y + 1);
check(
  `a cell inside a block selects it (got ${insideBox?.id ?? "none"})`,
  insideBox?.id === clickedBox.id && insideBox.fx !== undefined,
);
const gapCell = pinAt(boxHits, clickedBox.x + clickedBox.w, clickedBox.y, 0);
check(`a cell between blocks selects nothing (got ${gapCell?.id ?? "none"})`, gapCell === undefined);

const cell = { id: "t3", x: 20, y: 6, w: 1, h: 1 };
const onGlyph = pinAt([cell], 20, 6);
check("a pointer on a glyph pins that glyph", onGlyph?.id === "t3" && onGlyph.fx === 0);
check(
  `a pinned glyph lands on the same cell after a zoom (got ${pinnedCell(onGlyph!, cell).x})`,
  pinnedCell(onGlyph!, cell).x === 20 && pinnedCell(onGlyph!, cell).y === 6,
);

const box = { id: "t5", x: 10, y: 4, w: 24, h: 3 };
const inside = pinAt([box], 16, 5);
check(`a pointer inside a box pins a fraction of it (got ${inside?.fx?.toFixed(2)})`, Math.abs((inside?.fx ?? 0) - 6 / 24) < 1e-9);
const wider = { ...box, w: 48 };
check(
  `the pinned point scales with the box (got ${pinnedCell(inside!, wider).x})`,
  Math.abs(pinnedCell(inside!, wider).x - (10 + (6 / 24) * 48)) < 1e-9,
);

const far = pinAt([box], 10 + 24 + 40, 40);
check("a pointer far from every ticket pins nothing (falls back to the selection)", far === undefined);
const near = pinAt([{ ...box, x: 0 }, { ...box, id: "t4", x: 60 }], 58, 5);
check(`the nearest box wins (got ${near?.id})`, near?.id === "t4");

const stepped = scalePan({ x: 10, y: -6 }, 2);
check(`the pan follows the spacing (got ${stepped.x},${stepped.y})`, stepped.x === 20 && stepped.y === -12);
check("a broken ratio leaves the pan alone", scalePan({ x: 4, y: 4 }, Number.NaN).x === 4);

// A zoom step in either direction has to keep the ticket under the pointer, and the
// pan it produces has to be whole cells, or the ticket is drawn between columns.
const zoomPaintings = new Map<number, Painting>(
  ZOOM_STEPS.map((zoom) => [zoom, paintMap(tickets, { ...wide, zoom })]),
);
let probes = 0;
let unanchored = 0;
let fractional = 0;
for (const from of ZOOM_STEPS) {
  for (const direction of [1, -1]) {
    const to = stepZoom(from, direction);
    if (to === from) continue;
    const before = zoomPaintings.get(from)!;
    const after = zoomPaintings.get(to)!;
    for (const hit of before.hits) {
      for (const fraction of [0.1, 0.5, 0.9]) {
        const point = { x: hit.x + Math.floor(hit.w * fraction), y: hit.y + Math.floor(hit.h * fraction) };
        const pin = pinAt(before.hits, point.x, point.y);
        const target = pin && after.hits.find((entry) => entry.id === pin.id);
        if (!pin || !target) continue;
        const pan = panToPin(pin, target, point);
        const landed = pinAt(paintMap(tickets, { ...wide, zoom: to, panX: pan.x, panY: pan.y }).hits, point.x, point.y);
        probes++;
        if (!Number.isInteger(pan.x) || !Number.isInteger(pan.y)) fractional++;
        if (landed?.id !== pin.id) unanchored++;
      }
    }
  }
}
check(`every zoom step keeps the pointer's ticket (${probes} probes, ${unanchored} lost)`, probes > 0 && unanchored === 0);
check(`the anchored pan lands on whole cells (${fractional} fractional)`, fractional === 0);

// The panel's own zoom step, made with values rather than module state: a check can call
// exactly what the wheel calls, and the ticket under the pointer has to stay under it.
let panelProbes = 0;
let panelLost = 0;
for (const from of ZOOM_STEPS) {
  for (const direction of [1, -1]) {
    const to = stepZoom(from, direction);
    if (to === from) continue;
    const before = zoomPaintings.get(from)!;
    const unpanned = paintMap(tickets, { ...wide, zoom: to, panX: 0, panY: 0 });
    for (const hit of before.hits) {
      const point = { x: hit.x + 1, y: hit.y + 1 };
      const next = zoomAt(before, unpanned, point);
      const landed = pinAt(paintMap(tickets, { ...wide, zoom: next.zoom, panX: next.pan.x, panY: next.pan.y }).hits, point.x, point.y);
      panelProbes++;
      if (landed?.id !== hit.id) panelLost++;
    }
  }
}
check(
  `the panel's zoom step keeps the pointer's ticket (${panelProbes} probes, ${panelLost} lost)`,
  panelProbes > 0 && panelLost === 0,
);

// The panel's selection compensation, made with values: the block the eye is on keeps its
// cell, and nothing is asked for when no block moved or there was none to hold. A panel
// this narrow centres on the selection, so the layout moves under the new one.
const narrow = { width: 90, height: 24, title: "compensation check", zoom: 2 };
const beforeSelection = paintMap(tickets, { ...narrow, selected: "t1" });
const afterSelection = paintMap(tickets, { ...narrow, selected: "t5" });
const anchorBefore = beforeSelection.hits.find((hit) => hit.id === "t4")!;
const anchorAfter = afterSelection.hits.find((hit) => hit.id === "t4")!;
const shift = compensation(beforeSelection, afterSelection, "t4");
check(
  `selection compensation puts the anchor back (${shift ? `${shift.x},${shift.y}` : "none"})`,
  shift !== undefined && anchorAfter.x + shift.x === anchorBefore.x && anchorAfter.y + shift.y === anchorBefore.y,
);
check("compensation for an unmoved block asks for no pan", compensation(beforeSelection, beforeSelection, "t4") === undefined);
check("compensation without an anchor asks for no pan", compensation(beforeSelection, afterSelection, undefined) === undefined);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
