/**
 * Panel input and state rules checked without a terminal:
 * - the legend card is chrome: no ticket or wheel pin resolves under it, a click or double
 *   click on it neither selects, opens nor clears, and a wheel notch over it neither zooms
 *   nor anchors on a hidden ticket;
 * - a refresh failure keeps the last loaded map and shows its error in the warning row; a
 *   later success clears the error;
 * - a freshly opened panel starts on the first frontier ticket, whatever was selected before.
 */

import { paintMap, ticketAt, inLegend, pinInPainting } from "../src/render.ts";
import { zoomAt } from "../src/view.ts";
import { pressAt, resolveClick } from "../src/click.ts";
import { nextSnapshot, openPanelSelection } from "../src/panel.ts";
import type { Ticket } from "../src/layout.ts";
import type { MapGraph } from "../src/map.ts";
import { paintingFixture } from "./painting-fixture.ts";

// The same shape as the painting fixture: enough boxes to hide a few behind the legend.
const graph: Ticket[] = paintingFixture;

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const view = { width: 80, height: 30, title: "panel check", selected: "gh:103", zoom: 1 };
const painting = paintMap(graph, view);
const card = painting.legend;
if (!card) {
  console.log("FAIL the panel fixture has no legend card");
  process.exit(1);
}
check("the panel fixture has a legend card", card !== undefined);

const hidden: Array<{ x: number; y: number }> = [];
const quiet: Array<{ x: number; y: number }> = [];
for (let y = card.y; y < card.y + card.height; y++) {
  for (let x = card.x; x < card.x + card.width; x++) {
    const covered = painting.hits.some((hit) => x >= hit.x && x < hit.x + hit.w && y >= hit.y && y < hit.y + hit.h);
    (covered ? hidden : quiet).push({ x, y });
  }
}
check(`the fixture hides ticket cells under the legend (${hidden.length})`, hidden.length > 0);
check(`the fixture has legend cells over no ticket (${quiet.length})`, quiet.length > 0);

const leaks: string[] = [];
for (let y = card.y; y < card.y + card.height; y++) {
  for (let x = card.x; x < card.x + card.width; x++) {
    if (!inLegend(painting, x, y)) leaks.push(`${x},${y} is not in the legend`);
    const got = ticketAt(painting, x, y);
    if (got !== undefined) leaks.push(`${x},${y} resolves to ${got}`);
    const pinned = pinInPainting(painting, x, y);
    if (pinned !== undefined) leaks.push(`${x},${y} pins ${pinned.id}`);
  }
}
check(`no cell under the legend resolves to a ticket or a pin (${leaks.slice(0, 3).join("; ") || "none"})`, leaks.length === 0);

const visible = painting.hits
  .flatMap((hit) =>
    Array.from({ length: hit.h }, (_, row) =>
      Array.from({ length: hit.w }, (_, column) => ({ id: hit.id, x: hit.x + column, y: hit.y + row })),
    ).flat(),
  )
  .find((cell) => cell.x >= 0 && cell.y >= 0 && cell.x < view.width && cell.y < view.height && !inLegend(painting, cell.x, cell.y));
check(
  `a cell outside the legend still resolves to its ticket (${visible ? ticketAt(painting, visible.x, visible.y) : "none"})`,
  visible !== undefined && !inLegend(painting, visible.x, visible.y) && ticketAt(painting, visible.x, visible.y) === visible.id,
);

// A single click on the legend is not an empty-map click: it neither selects a hidden
// ticket nor clears the current selection, and a double click opens nothing.
for (const [name, cell] of [["a hidden ticket", hidden[0]!], ["blank legend", quiet[0]!]] as const) {
  const click = resolveClick(pressAt(painting, cell.x, cell.y), undefined, 1000);
  check(`a click on ${name} selects nothing`, click.select === undefined && click.open === undefined);
  check(`a click on ${name} clears nothing`, click.clear !== true);
  const first = resolveClick(pressAt(painting, cell.x, cell.y), undefined, 1000);
  const second = resolveClick(pressAt(painting, cell.x, cell.y), first.last, 1100);
  check(`a double click on ${name} opens nothing`, second.open === undefined && second.select === undefined && second.clear !== true);
}

// A wheel notch over any legend cell leaves the zoom and pan as they were, so no hidden
// ticket anchors the view.
const zoomed = paintMap(graph, { ...view, zoom: 1.5, panX: 0, panY: 0 });
const wheelLeaks: string[] = [];
for (let y = card.y; y < card.y + card.height; y++) {
  for (let x = card.x; x < card.x + card.width; x++) {
    const next = zoomAt(painting, zoomed, { x, y });
    if (
      next.zoom !== painting.options.zoom ||
      next.pan.x !== painting.options.panX ||
      next.pan.y !== painting.options.panY
    ) {
      wheelLeaks.push(`${x},${y} -> ${next.zoom}x ${next.pan.x},${next.pan.y}`);
    }
  }
}
check(`a wheel notch over the legend neither zooms nor anchors (${wheelLeaks.slice(0, 3).join("; ") || "none"})`, wheelLeaks.length === 0);

// Header, clear row, warning row, footer and a clipped overflow row are chrome like the
// legend: a press or click there names no ticket, clears nothing, opens nothing, and a
// wheel notch neither zooms nor anchors a hidden block.
const clippedView = { width: 80, height: 20, title: "chrome check", selected: "gh:103", zoom: 1 };
const clippedPainting = paintMap(graph, clippedView);
const clippedLimit = 2 + clippedPainting.area;
let clippedCell: { x: number; y: number } | undefined;
for (const node of clippedPainting.layout.nodes) {
  const left = node.x + clippedPainting.dx;
  const top = node.y + clippedPainting.dy;
  if (top + node.h <= clippedLimit || left >= clippedView.width || left + node.w <= 0) continue;
  for (let x = Math.max(0, left); x < Math.min(clippedView.width, left + node.w); x++) {
    if (!inLegend(clippedPainting, x, clippedLimit)) {
      clippedCell = { x, y: clippedLimit };
      break;
    }
  }
  if (clippedCell) break;
}
check("the chrome fixture has a clipped box reaching past the map limit", clippedCell !== undefined);
if (clippedCell) {
  const press = pressAt(clippedPainting, clippedCell.x, clippedCell.y);
  const click = resolveClick(press, undefined, 1000);
  check(
    `a press on a clipped overflow row behaves as chrome (got id ${press.id ?? "none"}, chrome ${press.chrome ?? false}, clear ${click.clear ?? false})`,
    press.id === undefined &&
      press.chrome === true &&
      click.select === undefined &&
      click.open === undefined &&
      click.clear !== true,
  );
  const nextZoom = paintMap(graph, { ...clippedView, zoom: 1.5 });
  const wheel = zoomAt(clippedPainting, nextZoom, clippedCell);
  check(
    `a wheel notch on a clipped overflow row behaves as chrome (got ${wheel.zoom}x pan ${wheel.pan.x},${wheel.pan.y})`,
    wheel.zoom === clippedPainting.options.zoom &&
      wheel.pan.x === clippedPainting.options.panX &&
      wheel.pan.y === clippedPainting.options.panY,
  );
}

// Every chrome row behaves the same way: header, clear row, warning row and footer.
{
  const worn = paintMap(graph, { ...view, error: "gh offline", warnings: ["a source warning"] });
  const nextZoom = paintMap(graph, { ...view, error: "gh offline", warnings: ["a source warning"], zoom: 1.5 });
  const chromeCells = [
    { name: "header", x: 3, y: 0 },
    { name: "clear row", x: 3, y: 1 },
    { name: "warning row", x: 2, y: view.height - 2 },
    { name: "footer", x: 3, y: view.height - 1 },
  ];
  const leaks: string[] = [];
  for (const cell of chromeCells) {
    const press = pressAt(worn, cell.x, cell.y);
    const click = resolveClick(press, undefined, 1000);
    const wheel = zoomAt(worn, nextZoom, cell);
    if (press.id !== undefined) leaks.push(`${cell.name} names ${press.id}`);
    if (press.chrome !== true) leaks.push(`${cell.name} is not chrome`);
    if (click.clear === true || click.select !== undefined || click.open !== undefined) leaks.push(`${cell.name} click acts on the map`);
    if (wheel.zoom !== worn.options.zoom || wheel.pan.x !== worn.options.panX || wheel.pan.y !== worn.options.panY) {
      leaks.push(`${cell.name} wheel changes ${wheel.zoom}x ${wheel.pan.x},${wheel.pan.y}`);
    }
  }
  check(`header, clear row, warning row and footer behave as chrome (${leaks.slice(0, 3).join("; ") || "clean"})`, leaks.length === 0);
}

// The refresh transition: a failure keeps whatever map was loaded last and carries the
// error; a success replaces the map and clears the error.
const graphOf = (tickets: Ticket[]): MapGraph => ({
  id: "gh:100",
  title: "panel check",
  tickets,
  warnings: [],
});
const firstGraph = graphOf(graph);
const loaded = nextSnapshot({}, { graph: firstGraph });
check(
  "a successful refresh stores the graph with no error",
  loaded.graph === firstGraph && loaded.error === undefined,
);
const failed = nextSnapshot(loaded, { error: "gh: network down" });
check(
  `a failed refresh keeps the last graph and records the error (got ${failed.graph === firstGraph ? "same graph" : "lost graph"}, "${failed.error ?? ""}")`,
  failed.graph === firstGraph && failed.error === "gh: network down",
);
const firstFailure = nextSnapshot({}, { error: "offline" });
check(
  "a failed first refresh keeps no graph and records the error",
  firstFailure.graph === undefined && firstFailure.error === "offline",
);
const errorView = { width: 80, height: 30, title: firstGraph.title, selected: "gh:103", zoom: 1 };
const failingPainting = paintMap(failed.graph!.tickets, {
  ...errorView,
  error: failed.error,
  warnings: ["a source warning"],
});
const errorRow = failingPainting.rows[errorView.height - 2] ?? "";
check(
  `a failed refresh keeps the map painted and shows the error in the warning row (got "${errorRow.trim()}")`,
  failingPainting.rows.join("\n").includes("#103") && errorRow.includes("gh: network down"),
);
check(
  `a failed refresh keeps source warnings beside the error (got "${errorRow.trim()}")`,
  errorRow.includes("gh: network down") && errorRow.includes("a source warning"),
);
const refreshedGraph = graphOf([...graph]);
const recovered = nextSnapshot(failed, { graph: refreshedGraph });
check(
  "a later successful refresh replaces the graph and clears the error",
  recovered.graph === refreshedGraph && recovered.error === undefined,
);
const recoveredPainting = paintMap(recovered.graph!.tickets, { ...errorView, error: recovered.error ?? "" });
const recoveredRow = recoveredPainting.rows[errorView.height - 2] ?? "";
check(
  `a later successful refresh clears the error from the warning row (got "${recoveredRow.trim()}")`,
  !recoveredRow.includes("gh: network down"),
);

// Opening the panel starts on the frontier, regardless of the previous visit's choice.
const selectionTickets: Ticket[] = [
  { id: "t1", title: "Map", type: "map", status: "open", blockedBy: [] },
  { id: "t2", title: "Ready", type: "task", status: "open", blockedBy: [] },
  { id: "t3", title: "Blocked", type: "task", status: "open", blockedBy: ["t2"] },
];
const opened = openPanelSelection(selectionTickets);
check(
  `opening seeds the first frontier ticket while other tickets exist (got ${opened ?? "none"})`,
  opened === "t2" && selectionTickets.some((entry) => entry.id === "t3"),
);
check("an empty map opens with no selection", openPanelSelection([]) === undefined);
check(
  "an open map with no frontier falls back to its first ticket",
  openPanelSelection([{ id: "t1", title: "Map", type: "map", status: "open", blockedBy: [] }]) === "t1",
);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
