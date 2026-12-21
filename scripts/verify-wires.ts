/**
 * Every wire on the map has to be its own line.
 *
 * Two wires drawn through one cell merge into a single glyph, so a reader cannot tell
 * them apart and the map claims a connection that is not there. Nothing on screen looks
 * broken when that happens, which is why this check reads the wires themselves instead of
 * the frame: it fails on the two shapes that produce a merge — two runs along one row, and
 * two runs down one column — and it takes a map shaped like the real ones, a hub that
 * feeds a wide fan and a fan that collects into one ticket.
 */

import { paintMap } from "../src/render.ts";
import type { Layout, Ticket, TicketType } from "../src/layout.ts";

const ticket = (id: string, title: string, type: TicketType, blockedBy: string[] = []): Ticket => ({
  id,
  title,
  type,
  status: "open",
  blockedBy,
});

// Nine topics, nine implementations, nine checks: the shape of a map where one ticket
// unblocks a whole fan, and it is the shape that used to draw the same line twice.
const topics = Array.from({ length: 9 }, (_, index) => `gh:${200 + index}`);
const implementations = Array.from({ length: 9 }, (_, index) => `gh:${300 + index}`);
const checks = Array.from({ length: 9 }, (_, index) => `gh:${400 + index}`);

const graph: Ticket[] = [
  { id: "gh:100", title: "Map of the new shell in two themes", type: "map", status: "open", blockedBy: [] },
  ticket("gh:101", "Inventory of the current shell", "research"),
  ticket("gh:102", "Tokens for two themes", "grilling", ["gh:101"]),
  ticket("gh:103", "One shell for every page", "task", ["gh:101"]),
  ...topics.map((id, index) => ticket(id, `Discussion of ${index + 1} screens`, "grilling", ["gh:102"])),
  ...implementations.map((id, index) => ticket(id, `Implementation of ${index + 1} screens`, "task", ["gh:103", topics[index]!])),
  ...checks.map((id, index) => ticket(id, `Check of ${index + 1} screens`, "task", [implementations[index]!])),
  ticket("gh:500", "Cleanup of the old shell", "task", checks),
];

const sizes = [
  [150, 44],
  [200, 60],
  [90, 30],
] as const;
const zooms = [1, 1.5, 2] as const;

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

/** What one wire covers, and in which direction, so a crossing stays distinct from a merge. */
function wireCells(points: Layout["edges"][number]["points"]) {
  const cells = new Map<string, string>();
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (a.y === b.y && a.x === b.x) continue;
    if (a.y === b.y) {
      for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) cells.set(`${x},${a.y}`, "h");
    } else {
      for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) cells.set(`${a.x},${y}`, "v");
    }
  }
  return cells;
}

const bends = (points: Layout["edges"][number]["points"]) =>
  points.filter((_point, index) => index > 0 && index < points.length - 1).length;

for (const [width, height] of sizes) {
  for (const zoom of zooms) {
    const options = { width, height, title: "wire check", selected: "gh:103", zoom };
    const layout = paintMap(graph, options).layout;
    const owners = new Map<string, string[]>();
    const broken: string[] = [];
    const unjoined: string[] = [];
    for (const edge of layout.edges) {
      const key = `${edge.from}>${edge.to}`;
      for (let i = 0; i + 1 < edge.points.length; i++) {
        const a = edge.points[i]!;
        const b = edge.points[i + 1]!;
        if (a.x !== b.x && a.y !== b.y) unjoined.push(key);
      }
      for (const [cell, direction] of wireCells(edge.points)) {
        const owner = `${cell}|${direction}`;
        owners.set(owner, [...(owners.get(owner) ?? []), key]);
      }
      if (edge.points.length < 2) broken.push(key);
    }
    const merged = [...owners.entries()].filter(([, keys]) => keys.length > 1);
    const where = merged.slice(0, 3).map(([owner, keys]) => `${owner} ${keys.join(" + ")}`);
    check(
      `${width}x${height}@${zoom}x: a wire never runs along another wire (${where.join("; ") || "none"})`,
      merged.length === 0,
    );
    check(`a wire of the ${width}x${height}@${zoom}x map is one piece (${unjoined.slice(0, 3).join(", ") || "none"})`, unjoined.length === 0 && broken.length === 0);
    check(`the ${width}x${height}@${zoom}x map draws one wire per dependency (${layout.edges.length})`, layout.edges.length === graph.filter((entry) => entry.type !== "map").reduce((sum, entry) => sum + entry.blockedBy.filter((id) => graph.some((other) => other.id === id)).length, 0));
  }
}

// A hub that leads to nine tickets opens nine rows on its border: one shared row would read
// as one arrow no matter how many dependencies leave the box.
const fan = paintMap(graph, { width: 200, height: 60, title: "fan check", selected: "gh:103", zoom: 2 }).layout;
const fanExits = fan.edges.filter((edge) => edge.from === "gh:103").map((edge) => edge.points[0]!.y);
check(`a fan leaves on a row of its own (${new Set(fanExits).size} of ${fanExits.length})`, new Set(fanExits).size === fanExits.length && fanExits.length === 9);

// The short wires keep the shape a reader already knows: out, down the lane, in. A map whose
// every wire bends twice is a map nobody follows, so the straight three-segment run stays
// the common case even when the fan is wide.
const straight = fan.edges.filter((edge) => bends(edge.points) === 2).length;
check(`most wires stay a single turn (${straight} of ${fan.edges.length})`, straight >= fan.edges.length * 0.6);

// Nothing on the map is left without a wire: a dependency the layout forgot would look like
// a ticket with no blocker at all.
const wired = new Set(fan.edges.map((edge) => `${edge.from}>${edge.to}`));
const missing = graph
  .filter((entry) => entry.type !== "map")
  .flatMap((entry) => entry.blockedBy.map((blocker) => `${blocker}>${entry.id}`))
  .filter((key) => !wired.has(key));
check(`every dependency has a wire (${missing.slice(0, 3).join(", ") || "none"})`, missing.length === 0);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
