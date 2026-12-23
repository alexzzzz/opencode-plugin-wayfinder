/**
 * Dragging a map reuses its layout instead of laying the graph out on every pointer move.
 *
 * A dense 60-ticket map is painted at one zoom and height, then panned through a run of
 * drag offsets. The layout is laid out once for that ticket list, zoom and height; only the
 * painted cells and hit rectangles move. A selection change and its compensating repaint
 * reuse the same layout too, and the target painting is handed back when the view matches.
 */

import {
  inLegend,
  layoutCallCount,
  mapPaintCount,
  paintMap,
  paintingFor,
  type PaintingCache,
  type ViewOptions,
} from "../src/render.ts";
import { compensation } from "../src/view.ts";
import type { Ticket, TicketType } from "../src/layout.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const ticket = (id: string, title: string, type: TicketType, blockedBy: string[] = []): Ticket => ({
  id,
  title,
  type,
  status: "open",
  blockedBy,
});

/** A dense 60-ticket map: ten layers of six stacked tickets with cross-layer dependencies. */
function denseGraph(): Ticket[] {
  const out: Ticket[] = [{ id: "gh:100", title: "The map", type: "map", status: "open", blockedBy: [] }];
  for (let i = 1; i < 60; i++) {
    const layer = Math.floor((i - 1) / 6);
    const row = (i - 1) % 6;
    const blockedBy: string[] = [];
    if (layer > 0) blockedBy.push(`gh:${100 + (layer - 1) * 6 + row + 1}`);
    if (layer > 1 && (row + layer) % 4 === 0) {
      blockedBy.push(`gh:${100 + (layer - 2) * 6 + ((row + 2) % 6) + 1}`);
    }
    out.push(ticket(`gh:${100 + i}`, `Ticket ${i} with a title`, "task", blockedBy));
  }
  return out;
}

const fixture = denseGraph();
const selected = "gh:101";
const view: ViewOptions = { width: 120, height: 40, title: "drag cache check", selected, zoom: 1 };

const beforeFirst = layoutCallCount();
paintMap(fixture, view);
const afterFirst = layoutCallCount();
check(
  `the dense ${fixture.length}-ticket fixture lays out once on the first paint (got ${afterFirst - beforeFirst} calls)`,
  fixture.length === 60 && afterFirst - beforeFirst === 1,
);

// A drag is a run of pan offsets at the same ticket list, zoom and height. Every painted
// frame has to come from the one layout the first paint built.
const dragOffsets: Array<[number, number]> = [
  [1, 0],
  [3, 1],
  [6, 2],
  [10, 4],
  [14, 5],
  [-2, -1],
  [-7, -3],
  [8, 2],
  [12, 3],
  [16, 4],
  [20, 5],
  [22, 6],
];
const beforeDragMaps = mapPaintCount();
for (const [panX, panY] of dragOffsets) {
  paintMap(fixture, { ...view, panX, panY });
}
const afterDragMaps = mapPaintCount();
check(
  `drag panning offsets the cached painting instead of painting the map again (got ${afterDragMaps - beforeDragMaps} extra map paints)`,
  afterDragMaps === beforeDragMaps,
);
const afterDrag = layoutCallCount();
check(
  `${dragOffsets.length} drag paints keep the same layout (got ${afterDrag - afterFirst} extra layout calls)`,
  afterDrag === afterFirst,
);

// Selection, pan and warnings are not layout inputs: none of them may trigger a layout.
paintMap(fixture, { ...view, selected: "gh:120" });
paintMap(fixture, { ...view, panX: 5, panY: 2, error: "gh offline", warnings: ["a source warning"] });
check(
  `selection, pan and warnings reuse the cached layout (got ${layoutCallCount() - afterFirst} extra)`,
  layoutCallCount() === afterFirst,
);

// Layout cache keys: a changed zoom, height or ticket list lays out once; panning within
// the new key reuses that one layout. The small map keeps the key checks quick.
const small: Ticket[] = [
  { id: "t1", title: "Map of the shell", type: "map", status: "open", blockedBy: [] },
  ticket("t2", "Layout cache", "task"),
  ticket("t3", "Pan the picture", "task", ["t2"]),
  ticket("t4", "Drag the pointer", "task", ["t2"]),
  ticket("t5", "Selection target", "task", ["t3", "t4"]),
];
const smallView: ViewOptions = { width: 80, height: 30, title: "key check", selected: "t2", zoom: 1 };

const keyStart = layoutCallCount();
const smallFirst = paintMap(small, smallView);
paintMap(small, { ...smallView, panX: 3, panY: 1 });
paintMap(small, { ...smallView, selected: "t5" });
check(
  `the small map lays out once for its first view and pans (got ${layoutCallCount() - keyStart} calls)`,
  layoutCallCount() - keyStart === 1,
);

// The painted cells and hit targets shift with the pan offset: no content stays behind and
// no hit rectangle drifts from its block. The small map fits the panel, so no ticket is
// clipped by the map rows and every hit is visible in both views.
const shiftX = 6;
const shiftY = 3;
const beforePanMaps = mapPaintCount();
const shifted = paintMap(small, { ...smallView, panX: shiftX, panY: shiftY });
check(
  `a pan offsets the cached painting rather than repainting the map (got ${mapPaintCount() - beforePanMaps} extra map paints)`,
  mapPaintCount() === beforePanMaps,
);
const deltaX = shifted.dx - smallFirst.dx;
const deltaY = shifted.dy - smallFirst.dy;
check(
  `a pan of ${shiftX},${shiftY} moves the map offset by those cells (got ${deltaX},${deltaY})`,
  deltaX === shiftX && deltaY === shiftY,
);

const hitProblems: string[] = [];
for (const left of smallFirst.hits) {
  const right = shifted.hits.find((hit) => hit.id === left.id);
  if (!right) {
    hitProblems.push(`${left.id} lost its hit`);
    continue;
  }
  if (
    right.x !== left.x + deltaX ||
    right.y !== left.y + deltaY ||
    right.w !== left.w ||
    right.h !== left.h
  ) {
    hitProblems.push(
      `${left.id} moved ${right.x - left.x},${right.y - left.y} instead of ${deltaX},${deltaY}`,
    );
  }
}
check(
  `hit targets shift with the pan (${smallFirst.hits.length} targets; ${hitProblems.slice(0, 3).join("; ") || "clean"})`,
  smallFirst.hits.length === small.length && hitProblems.length === 0,
);

const cellProblems: string[] = [];
let compared = 0;
const mapTop = 2;
const mapBottom = mapTop + smallFirst.area - 1;
for (let y = mapTop; y + deltaY <= mapBottom; y++) {
  for (let x = 0; x + deltaX < smallView.width; x++) {
    const nx = x + deltaX;
    const ny = y + deltaY;
    if (inLegend(smallFirst, x, y) || inLegend(shifted, nx, ny)) continue;
    compared++;
    if (smallFirst.cells[y]?.[x] !== shifted.cells[ny]?.[nx] || smallFirst.roles[y]?.[x] !== shifted.roles[ny]?.[nx]) {
      cellProblems.push(`${x},${y} -> ${nx},${ny}`);
    }
  }
}
check(
  `painted map cells translate with the pan (${compared} cells; ${cellProblems.slice(0, 3).join("; ") || "clean"})`,
  compared > 0 && cellProblems.length === 0,
);

const zoomStart = layoutCallCount();
paintMap(small, { ...smallView, zoom: 0.5 });
check(
  `a different zoom builds a new layout once (got ${layoutCallCount() - zoomStart} calls)`,
  layoutCallCount() - zoomStart === 1,
);
const afterZoom = layoutCallCount();
paintMap(small, { ...smallView, zoom: 0.5, panX: 4 });
paintMap(small, { ...smallView, zoom: 0.5, selected: "t3" });
check(
  `dragging and selecting at the zoom-out level reuse that layout (got ${layoutCallCount() - afterZoom} extra)`,
  layoutCallCount() === afterZoom,
);

const heightStart = layoutCallCount();
paintMap(small, { ...smallView, height: 24 });
check(
  `a different panel height builds a new layout once (got ${layoutCallCount() - heightStart} calls)`,
  layoutCallCount() - heightStart === 1,
);
const copyStart = layoutCallCount();
const copied = [...small];
paintMap(copied, smallView);
check(
  `a new ticket list builds its own layout once (got ${layoutCallCount() - copyStart} calls)`,
  layoutCallCount() - copyStart === 1,
);
const copyPanStart = layoutCallCount();
paintMap(copied, { ...smallView, panX: 2 });
check(
  `the new ticket list keeps its cached layout while panned (got ${layoutCallCount() - copyPanStart} extra)`,
  layoutCallCount() === copyPanStart,
);

// Selection compensation computes the target painting once: the next frame for that view
// reuses it instead of laying the same view out a second time.
const selectionFixture = [...small];
const cache: PaintingCache = {};
const selectionStart = layoutCallCount();
const showing = paintingFor(cache, selectionFixture, smallView);
cache.displayed = { painting: showing, tickets: selectionFixture };
const targetView: ViewOptions = { ...smallView, selected: "t5" };
const target = paintingFor(cache, selectionFixture, targetView);
const afterTarget = layoutCallCount();
check(
  `a selection target reuses the cached layout (got ${afterTarget - selectionStart} layout calls for two views)`,
  afterTarget - selectionStart === 1,
);
const reused = paintingFor(cache, selectionFixture, targetView);
check(
  "the next frame for the target view reuses the target painting",
  reused === target && reused.options.selected === "t5",
);
check(
  `reusing the target painting adds no layout (got ${layoutCallCount() - afterTarget} extra)`,
  layoutCallCount() === afterTarget,
);
const other = paintingFor(cache, selectionFixture, { ...targetView, selected: "t3" });
check(
  "a different target view paints a fresh painting",
  other !== target && other.options.selected === "t3",
);
const compensated = compensation(showing, target, "t2");
const nextView: ViewOptions = {
  ...smallView,
  selected: "t5",
  panX: compensated?.x ?? smallView.panX ?? 0,
  panY: compensated?.y ?? smallView.panY ?? 0,
};
const afterTargetMaps = mapPaintCount();
const afterCompensation = layoutCallCount();
const compensatedPainting = paintingFor(cache, selectionFixture, nextView);
check(
  `the compensating repaint reuses the target painting's map work (got ${mapPaintCount() - afterTargetMaps} extra map paints)`,
  mapPaintCount() === afterTargetMaps,
);
check(
  `the compensating repaint reuses the layout (got ${layoutCallCount() - afterCompensation} extra)`,
  layoutCallCount() === afterCompensation,
);
const anchorBefore = showing.hits.find((hit) => hit.id === "t2");
const anchorAfter = compensatedPainting.hits.find((hit) => hit.id === "t2");
check(
  `the compensated painting keeps the anchor block under the eye (${anchorBefore?.x},${anchorBefore?.y} -> ${anchorAfter?.x},${anchorAfter?.y})`,
  anchorBefore !== undefined && anchorAfter !== undefined && anchorAfter.x === anchorBefore.x && anchorAfter.y === anchorBefore.y,
);
check(
  "the compensated painting reports the compensated view",
  compensatedPainting.options.selected === "t5" && compensatedPainting.options.panX === nextView.panX && compensatedPainting.options.panY === nextView.panY,
);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
