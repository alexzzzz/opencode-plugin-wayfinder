/**
 * Arrow keys walk the map by geometry, not by id order:
 * - the block on the same row wins over one further down that starts closer;
 * - a column keeps its own order: down goes to the block right below, not to a nearer
 *   one in the next column;
 * - the pressed side that is empty leaves the selection alone instead of wrapping;
 * - the same rules hold on the real layout, at both zoom levels.
 */

import { step, type Direction } from "../src/nav.ts";
import type { Target } from "../src/cursor.ts";
import { paintMap } from "../src/render.ts";
import type { Ticket } from "../src/layout.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const box = (id: string, x: number, y: number, w = 10, h = 4): Target => ({ id, x, y, w, h });
const grid: Target[] = [
  box("a", 0, 0),
  box("b", 20, 0),
  box("e", 20, 5),
  box("c", 20, 10),
  box("d", 0, 10),
];
const go = (from: string, direction: Direction) => step(grid, from, direction) ?? "none";

check(`right follows the row, not the nearest start (got ${go("a", "right")})`, go("a", "right") === "b");
check(`down goes straight down the column (got ${go("a", "down")})`, go("a", "down") === "d");
check(`down again prefers the closer block below (got ${go("b", "down")})`, go("b", "down") === "e");
check(`right from the lower row keeps its row (got ${go("d", "right")})`, go("d", "right") === "c");
check(`up climbs the column (got ${go("d", "up")})`, go("d", "up") === "a");
check(`left keeps the row on the way back (got ${go("c", "left")})`, go("c", "left") === "d");
check(`right from the last column goes nowhere (got ${go("b", "right")})`, go("b", "right") === "none");
check(`up from the top row goes nowhere (got ${go("a", "up")})`, go("a", "up") === "none");
check(`an unknown block goes nowhere (got ${go("zz", "left")})`, go("zz", "left") === "none");

// A block one row down but far to the right does not steal a press down when the column
// has its own next block.
const skewed: Target[] = [box("top", 0, 0), box("under", 0, 6), box("side", 12, 5)];
check(`a press down stays in the column (got ${step(skewed, "top", "down")})`, step(skewed, "top", "down") === "under");

// The real layout: a map wider than the panel, so the answer has to come from cells the
// reader actually sees rather than from the order the ids were read in.
const tickets: Ticket[] = [
  { id: "t1", title: "Map source layer", type: "grilling", status: "open", blockedBy: [] },
  { id: "t2", title: "Graph layout", type: "prototype", status: "open", blockedBy: ["t1"] },
  { id: "t3", title: "Node contents", type: "grilling", status: "open", blockedBy: ["t1"] },
  { id: "t4", title: "Refreshing", type: "task", status: "open", blockedBy: ["t2"] },
  { id: "t5", title: "Vertical slice", type: "research", status: "open", blockedBy: ["t2", "t3"] },
  { id: "t6", title: "Panning", type: "task", status: "open", blockedBy: ["t4"] },
];
const options = { width: 120, height: 40, title: "nav check", selected: "t1", zoom: 1 };
const hits = paintMap(tickets, options).hits;
const centre = (hit: Target) => ({ x: hit.x + hit.w / 2, y: hit.y + hit.h / 2 });
const right = step(hits, "t1", "right");
const rightHit = hits.find((hit) => hit.id === right)!;
check(
  `on the map, right lands further right (got ${right} at x=${rightHit?.x})`,
  !!rightHit && centre(rightHit).x > centre(hits[0]!).x,
);
const down = step(hits, "t1", "down");
const downHit = hits.find((hit) => hit.id === down);
check(
  `on the map, down lands lower (got ${down})`,
  !!downHit && centre(downHit).y > centre(hits[0]!).y,
);

// Same rules one zoom out, where a ticket is a single cell and its number.
const far = { ...options, zoom: 0.5, selected: "t2" };
const farHits = paintMap(tickets, far).hits;
const farRight = step(farHits, "t2", "right");
const farRightHit = farHits.find((hit) => hit.id === farRight)!;
check(
  `at the glyph level, right still lands to the right (got ${farRight})`,
  !!farRightHit && centre(farRightHit).x > centre(farHits.find((hit) => hit.id === "t2")!).x,
);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
