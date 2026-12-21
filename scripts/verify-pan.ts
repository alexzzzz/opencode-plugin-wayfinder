/**
 * Checks the two things this change adds, without a TUI:
 * - panning moves the map and is clamped instead of losing the graph;
 * - the grab and drag maths behind the mouse handlers.
 */

import { mapFrame } from "./frame.ts";
import { paintMap, type ViewOptions } from "../src/render.ts";
import { frontierOf, type Ticket } from "../src/layout.ts";
import { NO_PAN, beginGrab, dragTo } from "../src/pan.ts";

const tickets: Ticket[] = [
  { id: "t1", title: "Map source layer", type: "grilling", status: "closed", blockedBy: [] },
  { id: "t2", title: "Graph layout", type: "prototype", status: "open", blockedBy: ["t1"] },
  { id: "t3", title: "Node contents", type: "grilling", status: "open", blockedBy: ["t2"] },
  { id: "t4", title: "Refreshing", type: "grilling", status: "open", blockedBy: ["t2"] },
  { id: "t5", title: "Vertical slice", type: "task", status: "open", blockedBy: ["t3", "t4"] },
];

const selected = [...frontierOf(tickets)][0] ?? "t1";
const options = { width: 60, height: 16, title: "pan check", selected };

/** One painting per view, and the frame read from it. */
const draw = (view: ViewOptions) => mapFrame(paintMap(tickets, view));

const still = draw(options);
const panned = draw({ ...options, panX: 12 });
const absurd = draw({ ...options, panX: 5000, panY: -5000 });

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

check("panning changes the frame", still !== panned);
// The clamp keeps every absurd offset at the same place: past the limit, more drag
// changes nothing, which is what stops the map from being dragged into empty space.
const absurdFar = draw({ ...options, panX: 9000, panY: -9000 });
check("a huge pan is clamped rather than runaway", absurd === absurdFar);
check("a huge pan does not throw", absurd.length > 0);

const grab = beginGrab(NO_PAN, 4, 4);
const dragged = dragTo(grab, 14, 6);
check(`drag right by 10 gives pan.x 10 (got ${dragged.x})`, dragged.x === 10);
check(`drag down by 2 gives pan.y 2 (got ${dragged.y})`, dragged.y === 2);

const second = dragTo(beginGrab(dragged, 10, 10), 5, 12);
check(`a second grab is relative to the current pan (got ${second.x},${second.y})`, second.x === 5 && second.y === 4);

const zoomedIn = draw({ ...options, selected: "t5" });
const zoomedInPanned = draw({ ...options, selected: "t5", panX: 9 });
check("the zoom-in box level responds to panning", zoomedIn !== zoomedInPanned);

const boxed = draw({ ...options, selected: "t5", zoom: 2 });
const boxedPanned = draw({ ...options, selected: "t5", zoom: 2, panX: 9 });
check("the boxed view responds to panning", boxed !== boxedPanned);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
