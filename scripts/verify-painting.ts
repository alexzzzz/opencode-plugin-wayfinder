/**
 * The painting is the frame and the geometry it was drawn from.
 *
 * A painting reports the view it was built for, its layout in layout coordinates, the
 * offset from those coordinates to the panel, and one rectangle per ticket. A rectangle
 * that drifts from the pixels makes a click land on a block the reader never pointed at,
 * and nothing on screen looks broken when it happens, so this check joins the two: the
 * cells inside a ticket's rectangle must carry that ticket's id, no two rectangles may
 * share a cell, and a cell outside every rectangle must name no ticket.
 */

import { canReuse, inLegend, inMap, mapArea, paintMap, pinInPainting, sameView, ticketAt } from "../src/render.ts";
import { shortId } from "../src/layout.ts";
import type { Ticket, TicketType } from "../src/layout.ts";
import { paintingFixture } from "./painting-fixture.ts";

const ticket = (id: string, title: string, type: TicketType, blockedBy: string[] = []): Ticket => ({
  id,
  title,
  type,
  status: "open",
  blockedBy,
});

// A map shaped like the real ones: shared with the panel check.
const graph: Ticket[] = paintingFixture;

const sizes = [
  [400, 60],
  [160, 40],
  [100, 32],
  [60, 24],
] as const;
const zooms = [0.5, 0.75, 1, 1.5, 2, 3] as const;

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

// The painting names the view it was built for, defaults included: a panel that compares
// the painting's options with the live view has to see the same numbers it paints from.
const view = { width: 160, height: 40, title: "painting check", selected: "gh:103", zoom: 2 };
const painting = paintMap(graph, view);
check(
  `a painting reports the view it was built for (got ${JSON.stringify(painting.options)})`,
  sameView(painting.options, view),
);

// A second view is a second painting: nothing here may hand back the first.
const other = paintMap(graph, { ...view, selected: "gh:105", panX: 2, panY: -1, zoom: 1 });
check(
  `a painting of another view reports that view (got ${other.options?.selected} at ${other.options?.zoom}x)`,
  other.options?.selected === "gh:105" && other.options?.zoom === 1 && other.options?.panX === 2,
);
check("a painting of another view is another painting", other !== painting && !sameView(other.options, view));

// The cache decision: a painting answers for a view only when it was built for it and drew
// the same tickets. A refresh swaps the tickets without touching the view, and the old
// picture would name blocks that no longer exist, so both halves of the question are asked
// in one named place.
const cached = { painting, tickets: graph };
check("a painting is reused for the view it was built for", canReuse(cached, graph, view));
check("a painting is not reused for another view", !canReuse(cached, graph, { ...view, zoom: 1 }));
check("a painting is not reused when its source warnings change", !canReuse(cached, graph, { ...view, warnings: ["a source warning"] }));
check("a painting is reused for equal source warnings", canReuse(cached, graph, { ...view, warnings: [] }));
check("a painting is not reused once the tickets changed", !canReuse(cached, [...graph], view));
check("nothing is reused when nothing was painted", !canReuse(undefined, graph, view));

// The offset is stated: layout coordinates plus the painting's offset are panel cells.
const offsetHits = graph.map((entry) => {
  const node = painting.layout.byId.get(entry.id);
  const hit = painting.hits.find((candidate) => candidate.id === entry.id);
  if (!node || !hit) return `${entry.id} missing`;
  if (hit.x !== node.x + painting.dx || hit.y !== node.y + painting.dy) return `${entry.id} at ${hit.x},${hit.y}`;
  if (hit.w !== node.w || hit.h !== node.h) return `${entry.id} sized ${hit.w}x${hit.h}`;
  return undefined;
}).filter((problem): problem is string => problem !== undefined);
check(`the offset places the layout in the panel (${offsetHits.slice(0, 3).join("; ") || "stated"})`, offsetHits.length === 0);

// Every rectangle, at every panel size and zoom: the cells it names, the cells it holds,
// and the cells outside it. Each failure keeps its own list, so a red line names its cause.
const missing: string[] = [];
const unwritten: string[] = [];
const unresolved: string[] = [];
const shared: string[] = [];
const stray: string[] = [];
const idle: string[] = [];
const legendLeaks: string[] = [];
const problems = { count: 0, text: 0, inside: 0, overlap: 0, outside: 0, unread: 0, legend: 0 };
let legendCells = 0;
let hiddenUnderLegend = 0;

for (const [width, height] of sizes) {
  for (const zoom of zooms) {
    const options = { width, height, title: "painting check", selected: "gh:103", zoom };
    const sized = paintMap(graph, options);
    const label = `${width}x${height}@${zoom}x`;
    const hitIds = sized.hits.map((hit) => hit.id);
    const paintedIds = sized.painted;
    const paintedMatches =
      hitIds.length === paintedIds.length &&
      hitIds.every((id, index) => id === paintedIds[index]) &&
      paintedIds.every((id) => sized.layout.byId.has(id));
    if (!paintedMatches) {
      problems.count++;
      missing.push(`${label} ${sized.hits.length} hits for ${paintedIds.length} painted tickets`);
      continue;
    }

    // Cells owned by a rectangle, in panel coordinates.
    const owner = new Map<string, string>();
    for (const hit of sized.hits) {
      for (let y = Math.max(0, hit.y); y < Math.min(height, hit.y + hit.h); y++) {
        for (let x = Math.max(0, hit.x); x < Math.min(width, hit.x + hit.w); x++) {
          const key = `${x},${y}`;
          const holder = owner.get(key);
          if (holder !== undefined && holder !== hit.id) {
            problems.overlap++;
            shared.push(`${label} ${holder} and ${hit.id} share ${key}`);
          }
          owner.set(key, hit.id);
          // The legend card is chrome painted over the map: a cell under it names no
          // ticket, so the rectangle-to-ticket assertion skips legend cells.
          if (inLegend(sized, x, y)) continue;
          // A cell of a rectangle has to resolve to the ticket that rectangle names.
          const got = ticketAt(sized, x, y);
          if (got !== hit.id) {
            problems.inside++;
            unresolved.push(`${label} ${key} in ${hit.id} resolves to ${got ?? "none"}`);
          }
        }
      }
    }

    // No cell on the legend card may resolve to a ticket or a zoom pin, including cells
    // where a hidden ticket's rectangle lies behind the card.
    if (sized.legend) {
      const card = sized.legend;
      for (let y = card.y; y < card.y + card.height; y++) {
        for (let x = card.x; x < card.x + card.width; x++) {
          legendCells++;
          if (owner.has(`${x},${y}`)) hiddenUnderLegend++;
          const got = ticketAt(sized, x, y);
          const pinned = pinInPainting(sized, x, y);
          if (got !== undefined || pinned !== undefined) {
            problems.legend++;
            legendLeaks.push(`${label} ${x},${y} resolves to ${got ?? "none"}/${pinned?.id ?? "none"}`);
          }
        }
      }
    }

    // The block's id is written inside its own rectangle. A rectangle the panel crops or
    // the legend card covers can lose the id, so only a whole, uncovered one is read: a
    // cropped block is a viewport question, not a geometry one. "Covers" is overlap on both
    // axes: a rectangle that clears the card vertically is read even when it stands beside
    // it, or a wide map would skip every box that happens to share the card's rows.
    const card = sized.legend;
    let read = 0;
    for (const hit of sized.hits) {
      if (hit.x < 0 || hit.y < 0 || hit.x + hit.w > width || hit.y + hit.h > height) continue;
      if (
        card &&
        hit.x < card.x + card.width &&
        hit.x + hit.w > card.x &&
        hit.y < card.y + card.height &&
        hit.y + hit.h > card.y
      ) continue;
      read++;
      const text = Array.from({ length: hit.h }, (_, row) => (sized.rows[hit.y + row] ?? "").slice(hit.x, hit.x + hit.w))
        .join("\n");
      if (!text.includes(shortId(hit.id))) {
        problems.text++;
        unwritten.push(`${label} ${hit.id} is not written in its rectangle`);
      }
    }
    // A view that reads no whole rectangle asserts nothing about the pixels, so a guard that
    // grew too eager would turn this check green without looking at a single box.
    if (read === 0) {
      problems.unread++;
      idle.push(`${label} reads no whole rectangle`);
    }

    // A cell outside every rectangle names no ticket: the gaps between blocks, the header
    // and the chrome belong to no block, whatever a click does with them.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (owner.has(`${x},${y}`)) continue;
        const got = ticketAt(sized, x, y);
        if (got !== undefined) {
          problems.outside++;
          stray.push(`${label} ${x},${y} outside every rectangle resolves to ${got}`);
        }
      }
    }
  }
}

const say = (list: string[]) => list.slice(0, 3).join("; ") || "none";
check(`every view reports one rectangle per ticket (${problems.count} bad views; ${say(missing)})`, problems.count === 0);
check(`every rectangle holds the cells of its ticket (${problems.text} bad; ${say(unwritten)})`, problems.text === 0);
check(`every visible cell of a rectangle resolves to its ticket (${problems.inside} bad; ${say(unresolved)})`, problems.inside === 0);
check(`two rectangles never share a cell (${problems.overlap} shared; ${say(shared)})`, problems.overlap === 0);
check(`a cell outside every rectangle names no ticket (${problems.outside} bad; ${say(stray)})`, problems.outside === 0);
check(`every view reads at least one whole rectangle (${problems.unread} idle; ${say(idle)})`, problems.unread === 0);
check(
  `no cell under the legend resolves to a ticket or a pin (${problems.legend} bad in ${legendCells} cells; ${say(legendLeaks)})`,
  problems.legend === 0 && legendCells > 0,
);
check(`the sweep covers a ticket hidden under the legend (${hiddenUnderLegend} cells)`, hiddenUnderLegend > 0);

// Hits are clipped to the rows the map actually paints: nothing on the header or
// clear row above the map, the warning and footer rows, or the clipped overflow past
// the map limit may name a ticket or pin one. A box that runs past the map limit keeps
// a rectangle only for the rows it painted, and panning never moves that boundary.
const chromeChecks = [
  { width: 60, height: 20, zoom: 1, panX: 0, panY: 0 },
  { width: 80, height: 30, zoom: 2, panX: 0, panY: 0 },
  { width: 100, height: 24, zoom: 1, panX: 3, panY: 0 },
  { width: 120, height: 32, zoom: 0.75, panX: -4, panY: 0 },
  { width: 80, height: 20, zoom: 1, panX: 0, panY: 5 },
  { width: 80, height: 20, zoom: 1, panX: 0, panY: -5 },
  { width: 80, height: 20, zoom: 1, panX: 0, panY: -100 },
  { width: 80, height: 20, zoom: 1, panX: 0, panY: 100 },
];
const chromeLeaks: string[] = [];
const hitBounds: string[] = [];
const clippedHits: string[] = [];
const paintedClips: string[] = [];
let clippedBoxes = 0;
let paintedClipCells = 0;
for (const probe of chromeChecks) {
  const options = { width: probe.width, height: probe.height, title: "chrome check", selected: "gh:103", zoom: probe.zoom, panX: probe.panX, panY: probe.panY };
  const sized = paintMap(graph, options);
  const label = `${probe.width}x${probe.height}@${probe.zoom}x pan ${probe.panX},${probe.panY}`;
  const mapBottom = 2 + sized.area;
  const hitsById = new Map(sized.hits.map((hit) => [hit.id, hit]));
  const paintedIds = new Set(sized.painted);
  const clippedIds = new Set(sized.clipped);
  for (const node of sized.layout.nodes) {
    const hit = hitsById.get(node.id);
    const shouldPaint = paintedIds.has(node.id);
    if (shouldPaint !== (hit !== undefined)) {
      hitBounds.push(`${label} ${node.id} painted=${shouldPaint} but hit=${hit !== undefined}`);
      continue;
    }
    if (!hit) continue;
    // The painting states which tickets it painted and which were clipped; the hit must
    // lie inside that ticket's full rectangle and inside the rows the map paints.
    const fullTop = node.y + sized.dy;
    const fullBottom = fullTop + node.h;
    if (hit.x !== node.x + sized.dx || hit.w !== node.w || hit.y < fullTop || hit.y + hit.h > fullBottom) {
      hitBounds.push(`${label} ${hit.id} hit ${hit.x},${hit.y} ${hit.w}x${hit.h} outside its block`);
    }
    const sampleX = Math.max(0, Math.min(probe.width - 1, hit.x));
    if (!inMap(sized, sampleX, hit.y) || !inMap(sized, sampleX, hit.y + hit.h - 1)) {
      hitBounds.push(`${label} ${hit.id} hit rows ${hit.y}..${hit.y + hit.h - 1} leave the painted map`);
    }
    if (clippedIds.has(node.id)) {
      if (fullTop < 2 && hit.y !== 2) {
        hitBounds.push(`${label} ${hit.id} top-clipped hit starts at ${hit.y}, limit 2`);
      }
      if (fullBottom > 2 + sized.area) {
        clippedBoxes++;
        if (hit.y + hit.h !== 2 + sized.area) {
          clippedHits.push(`${label} ${hit.id} hit ends at ${hit.y + hit.h}, limit ${2 + sized.area}`);
        }
      }
    } else if (hit.y !== fullTop || hit.y + hit.h !== fullBottom) {
      hitBounds.push(`${label} ${hit.id} unclipped hit rows ${hit.y}..${hit.y + hit.h - 1}, full ${fullTop}..${fullBottom - 1}`);
    }
  }
  for (const node of sized.layout.nodes) {
    if (clippedIds.has(node.id) && !paintedIds.has(node.id)) hitBounds.push(`${label} ${node.id} is clipped but not painted`);
    if (clippedIds.has(node.id)) {
      const fullTop = node.y + sized.dy;
      const fullBottom = fullTop + node.h;
      if (fullTop >= 2 && fullBottom <= 2 + sized.area) {
        hitBounds.push(`${label} ${node.id} is clipped without leaving the painted map`);
      }
    }
  }
  for (let y = 0; y < probe.height; y++) {
    if (y >= 2 && y < mapBottom) continue;
    for (let x = 0; x < probe.width; x++) {
      const got = ticketAt(sized, x, y);
      const pin = pinInPainting(sized, x, y);
      if (got !== undefined || pin !== undefined) {
        chromeLeaks.push(`${label} ${x},${y} resolves to ${got ?? "none"}/${pin?.id ?? "none"}`);
      }
    }
  }
  // A clipped box keeps a target for whatever part of it is painted on the panel.
  for (const hit of sized.hits) {
    if (!clippedIds.has(hit.id)) continue;
    let found = false;
    for (let y = hit.y; y < hit.y + hit.h && !found; y++) {
      for (let x = Math.max(0, hit.x); x < Math.min(probe.width, hit.x + hit.w); x++) {
        if (inLegend(sized, x, y)) continue;
        if (ticketAt(sized, x, y) === hit.id) {
          paintedClipCells++;
          found = true;
          break;
        }
      }
    }
    if (!found && hit.x < probe.width && hit.x + hit.w > 0) {
      paintedClips.push(`${label} ${hit.id} has no painted cell resolving to it`);
    }
  }
}
check(`every hit stays in the painted map rows (${hitBounds.slice(0, 2).join("; ") || `${chromeChecks.length} views`})`, hitBounds.length === 0);
check(`a box clipped at the map limit has no hit on unpainted rows (${clippedHits.slice(0, 2).join("; ") || `${clippedBoxes} clipped boxes`})`, clippedHits.length === 0 && clippedBoxes > 0);
check(`a clipped box keeps a target for its painted rows (${paintedClips.slice(0, 2).join("; ") || `${paintedClipCells} visible cells`})`, paintedClips.length === 0 && paintedClipCells > 0);
check(`no chrome row or clipped overflow resolves to a ticket or pin (${chromeLeaks.slice(0, 3).join("; ") || "clean"})`, chromeLeaks.length === 0);

// The map area ends above the warning row: a box whose bottom border lies in the map
// area keeps that border painted, the header's cut marker agrees with the row the map
// actually stops on, and the warning keeps its own row at height-2 beside the legend.
const warnedGraph: Ticket[] = [
  { id: "gh:200", title: "Map", type: "map", status: "open", blockedBy: [] },
  ticket("gh:201", "Alpha", "task"),
  ticket("gh:202", "Beta", "task", ["gh:201"]),
  ticket("gh:203", "Gamma", "task", ["gh:202"]),
];
const smallGraph: Ticket[] = [
  { id: "gh:300", title: "Map", type: "map", status: "open", blockedBy: [] },
  ticket("gh:301", "Solo", "task"),
];
const frameHeights = [12, 13, 14, 16, 20, 26, 32];
const areaProblems: string[] = [];
const markerProblems: string[] = [];
const borderProblems: string[] = [];
const warningProblems: string[] = [];
let checkedBorders = 0;
let checkedFits = 0;
const bottomBorder = /[─═]/;
const bottomLeft = /[└╚]/;
const bottomRight = /[┘╝]/;
const overlapsRect = (
  box: { x: number; y: number; w: number; h: number },
  rect: { x: number; y: number; width: number; height: number },
) => box.x < rect.x + rect.width && box.x + box.w > rect.x && box.y < rect.y + rect.height && box.y + box.h > rect.y;

for (const height of frameHeights) {
  let areaChecked = false;
  for (const [name, graph] of [["warned", warnedGraph], ["small", smallGraph]] as const) {
    const options = { width: 80, height, title: "area check", selected: graph[1]!.id, zoom: 1, warnings: ["a source warning"] };
    const painted = paintMap(graph, options);
    const label = `${name} 80x${height}`;
    // The painting reports the rows the map owns; they must match mapArea and stop above
    // the warning row (height-2), so the blank row there cannot erase a box border.
    if (!areaChecked) {
      areaChecked = true;
      const mapBottom = 2 + painted.area - 1;
      if (painted.area !== mapArea(height) || mapBottom >= height - 2) {
        areaProblems.push(`${height}: painting area ${painted.area} reaches row ${mapBottom}, warning row is ${height - 2}`);
      }
    }
    const cells = painted.cells;
    const card = painted.legend;
    const cellAt = (x: number, y: number) => cells[y]?.[x] ?? " ";
    const bottom = 2 + painted.area - 1;
    const layoutBottom = painted.dy + painted.layout.height - 1;
    const continues = layoutBottom > bottom;
    const header = painted.rows[0] ?? "";
    if (header.includes("▼") !== continues) {
      markerProblems.push(`${label} layout bottom ${layoutBottom}, map bottom ${bottom}: header "${header.trim()}"`);
    }
    const fits = painted.dy >= 2 && !continues;
    if (fits) checkedFits++;

    for (const hit of painted.hits) {
      if (hit.x < 0 || hit.y < 2 || hit.x + hit.w > options.width || hit.y + hit.h - 1 > bottom) continue;
      if (card && overlapsRect(hit, card)) continue;
      checkedBorders++;
      const y = hit.y + hit.h - 1;
      const left = cellAt(hit.x, y);
      const right = cellAt(hit.x + hit.w - 1, y);
      if (!bottomLeft.test(left) || !bottomRight.test(right)) {
        borderProblems.push(`${label} ${hit.id} bottom corners "${left}${right}" at row ${y}`);
        continue;
      }
      for (let x = hit.x + 1; x < hit.x + hit.w - 1; x++) {
        if (!bottomBorder.test(cellAt(x, y))) {
          borderProblems.push(`${label} ${hit.id} bottom border "${cellAt(x, y)}" at ${x},${y}`);
          break;
        }
      }
    }

    const warnRow = painted.rows[height - 2] ?? "";
    if (!warnRow.trimStart().startsWith("!")) {
      warningProblems.push(`${label} warning row "${warnRow}"`);
    }
    if (card) {
      let cardBottom = "";
      for (let x = card.x; x < options.width; x++) cardBottom += cellAt(x, height - 2);
      if (!cardBottom.startsWith("└") || !cardBottom.includes("┘")) {
        warningProblems.push(`${label} legend bottom overwritten on the warning row (got "${cardBottom.trimEnd()}")`);
      }
      for (let x = card.x; x < options.width; x++) {
        if (painted.roles[height - 2]?.[x] === "warning") {
          warningProblems.push(`${label} warning text runs into the legend at ${x},${height - 2}`);
          break;
        }
      }
    }
  }
}

check(`the painting area matches mapArea and stops above the warning row (${areaProblems.slice(0, 2).join("; ") || "every height"})`, areaProblems.length === 0);
check(`the cut marker agrees with the map's bottom row (${markerProblems.slice(0, 2).join("; ") || "every height"})`, markerProblems.length === 0);
check(
  `a box bottom in the map area keeps its border (${borderProblems.slice(0, 2).join("; ") || `${checkedBorders} borders, ${checkedFits} fitting views`})`,
  borderProblems.length === 0 && checkedBorders > 0 && checkedFits > 0,
);
check(`the warning keeps its own row beside the legend (${warningProblems.slice(0, 2).join("; ") || "every height"})`, warningProblems.length === 0);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
