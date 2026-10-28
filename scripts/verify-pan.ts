/**
 * Checks the two things this change adds, without a TUI:
 * - panning moves the overview and is clamped instead of losing the graph;
 * - the grab and drag maths behind the mouse handlers.
 */

import { renderDetail, renderOverview } from "../src/render.ts";
import { frontierOf, type Ticket } from "../src/layout.ts";
import { NO_PAN, beginGrab, dragTo, scrollPan } from "../src/pan.ts";

const tickets: Ticket[] = [
  { id: "t1", title: "Map source layer", type: "grilling", status: "closed", blockedBy: [] },
  { id: "t2", title: "Graph layout", type: "prototype", status: "open", blockedBy: ["t1"] },
  { id: "t3", title: "Node contents", type: "grilling", status: "open", blockedBy: ["t2"] },
  { id: "t4", title: "Refreshing", type: "grilling", status: "open", blockedBy: ["t2"] },
  { id: "t5", title: "Vertical slice", type: "task", status: "open", blockedBy: ["t3", "t4"] },
];

const selected = [...frontierOf(tickets)][0] ?? "t1";
const options = { width: 60, height: 16, title: "pan check", selected };

const still = renderOverview(tickets, options);
const panned = renderOverview(tickets, { ...options, panX: 12 });
const absurd = renderOverview(tickets, { ...options, panX: 5000, panY: -5000 });

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

check("panning changes the frame", still !== panned);
check("a huge pan still leaves part of the graph on screen", /[●○◐×▣]/.test(absurd));
check("a huge pan does not throw", absurd.length > 0);

const grab = beginGrab(NO_PAN, 4, 4);
const dragged = dragTo(grab, 14, 6);
check(`drag right by 10 gives pan.x 10 (got ${dragged.x})`, dragged.x === 10);
check(`drag down by 2 gives pan.y 2 (got ${dragged.y})`, dragged.y === 2);

const second = dragTo(beginGrab(dragged, 10, 10), 5, 12);
check(`a second grab is relative to the current pan (got ${second.x},${second.y})`, second.x === 5 && second.y === 4);

const detail = renderDetail(tickets, { ...options, selected: "t5" });
const detailPanned = renderDetail(tickets, { ...options, selected: "t5", panX: 9 });
check("detail responds to panning", detail !== detailPanned);

const scrolled = scrollPan(NO_PAN, 3);
check(`wheel down moves the view down 6 rows (got ${scrolled.y})`, scrolled.y === 6);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
