/**
 * Every wire on the map has to be its own line.
 *
 * Two wires drawn through one cell in one direction merge into a single glyph, so a reader
 * cannot tell them apart and the map claims a connection that is not there. Nothing on
 * screen looks broken when that happens, which is why this check reads the wires through
 * the router's own cell trace instead of copying its traversal: it fails on the shapes
 * that produced a merge — glyphs at 0.5x/0.75x and boxes at 1x and up, the audit maps
 * with swapped rows and long jump tails, and deterministic varied maps with hubs, fans,
 * shared blockers, skipped columns and cycles.
 */

import { paintMap } from "../src/render.ts";
import { cellsOf, type LayoutEdge, type Point, type Ticket, type TicketType } from "../src/layout.ts";

const ticket = (id: string, title: string, type: TicketType, blockedBy: string[] = []): Ticket => ({
  id,
  title,
  type,
  status: "open",
  blockedBy,
});

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

/**
 * The router's notion of an occupied cell, pinned as a contract. The merge check below
 * reads every wire through `cellsOf`; if the router changes what a horizontal, vertical
 * or corner cell is, this fails instead of letting the check agree with a moved goalpost.
 */
const trace = cellsOf([
  { x: 0, y: 0 },
  { x: 2, y: 0 },
  { x: 2, y: 2 },
  { x: 2, y: 2 },
]);
const traceOk =
  trace.size === 5 &&
  trace.get("0,0")?.h === true &&
  trace.get("0,0")?.v === false &&
  trace.get("1,0")?.h === true &&
  trace.get("1,0")?.v === false &&
  trace.get("2,0")?.h === true &&
  trace.get("2,0")?.v === true &&
  trace.get("2,1")?.h === false &&
  trace.get("2,1")?.v === true &&
  trace.get("2,2")?.h === false &&
  trace.get("2,2")?.v === true &&
  !trace.has("1,1");
check("the router trace marks cells and directions (h, v, corners, repeated points)", traceOk);

interface Merge {
  owner: string;
  keys: string[];
}

/**
 * Cells two wires use in the same direction. On a boxed map every edge has its own port
 * cell and row, so any two distinct edges sharing a cell is a merge. A glyph has one port
 * cell per side: wires that leave the same ticket or enter the same ticket share that
 * ticket's port run to their own lanes by design, so on a glyph map only distinct wires
 * that share no ticket may never meet in a cell.
 */
function mergedCells(edges: LayoutEdge[], glyph: boolean): Merge[] {
  const owners = new Map<string, string[]>();
  for (const edge of edges) {
    const key = `${edge.from}>${edge.to}`;
    for (const [cell, use] of cellsOf(edge.points)) {
      for (const direction of ["h", "v"] as const) {
        if (!use[direction]) continue;
        const owner = `${cell}|${direction}`;
        owners.set(owner, [...(owners.get(owner) ?? []), key]);
      }
    }
  }
  const merged: Merge[] = [];
  for (const [owner, raw] of owners) {
    const keys = [...new Set(raw)];
    if (keys.length < 2) continue;
    if (!glyph) {
      merged.push({ owner, keys });
      continue;
    }
    const ends = keys.map((key) => key.split(">"));
    const badPair = ends.some((a, i) => ends.some((b, j) => j > i && a[0] !== b[0] && a[1] !== b[1]));
    if (badPair) merged.push({ owner, keys });
  }
  return merged;
}

/** Re-deriving the overlap detector on known wires proves it can fail, not just pass. */
const horizontalOverlap = mergedCells(
  [
    { from: "a", to: "b", points: [{ x: 0, y: 0 }, { x: 2, y: 0 }] },
    { from: "c", to: "d", points: [{ x: 1, y: 0 }, { x: 3, y: 0 }] },
  ],
  false,
);
const crossing = mergedCells(
  [
    { from: "a", to: "b", points: [{ x: 0, y: 0 }, { x: 2, y: 0 }] },
    { from: "c", to: "d", points: [{ x: 2, y: 0 }, { x: 2, y: 3 }] },
  ],
  false,
);
check("the merge check flags a shared direction and allows a crossing", horizontalOverlap.length > 0 && crossing.length === 0);

/** One joined path: every consecutive pair of points is on one row or one column. */
function brokenPaths(edges: LayoutEdge[]): string[] {
  const broken: string[] = [];
  for (const edge of edges) {
    const key = `${edge.from}>${edge.to}`;
    if (edge.points.length < 2) {
      broken.push(`${key} short`);
      continue;
    }
    for (let i = 0; i + 1 < edge.points.length; i++) {
      const a = edge.points[i]!;
      const b = edge.points[i + 1]!;
      if (a.x !== b.x && a.y !== b.y) {
        broken.push(`${key}@${i}`);
        break;
      }
    }
    if (edge.points.every((p, i) => i === 0 || (p.x === edge.points[i - 1]!.x && p.y === edge.points[i - 1]!.y))) {
      broken.push(`${key} empty`);
    }
  }
  return broken;
}

const where = (merged: Merge[]) =>
  merged
    .slice(0, 3)
    .map(({ owner, keys }) => `${owner} ${keys.join(" + ")}`)
    .join("; ");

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
const zooms = [0.5, 0.75, 1, 1.5, 2, 3] as const;

for (const [width, height] of sizes) {
  for (const zoom of zooms) {
    const options = { width, height, title: "wire check", selected: "gh:103", zoom };
    const layout = paintMap(graph, options).layout;
    const glyph = zoom < 1;
    const merged = mergedCells(layout.edges, glyph);
    const broken = brokenPaths(layout.edges);
    check(
      `${width}x${height}@${zoom}x: a wire never runs along another wire (${where(merged) || "none"})`,
      merged.length === 0,
    );
    check(`a wire of the ${width}x${height}@${zoom}x map is one piece (${broken.slice(0, 3).join(", ") || "none"})`, broken.length === 0);
    check(`the ${width}x${height}@${zoom}x map draws one wire per dependency (${layout.edges.length})`, layout.edges.length === graph.filter((entry) => entry.type !== "map").reduce((sum, entry) => sum + entry.blockedBy.filter((id) => graph.some((other) => other.id === id)).length, 0));
  }
}

// The audit's glyph reproduction: the map and six tickets whose dependencies share rows
// once the router stops keeping cells at the mark level. At 0.5x and 0.75x every pair of
// distinct wires that does not share a ticket must stay apart, and each wire is one piece.
const glyphRepro: Ticket[] = [
  { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] },
  ticket("gh:100", "Graph focus drag box zoom", "task"),
  ticket("gh:101", "Graph panel layout source mark", "task", ["gh:100"]),
  ticket("gh:102", "zoom wire cursor hover Map footer", "task", ["gh:101"]),
  ticket("gh:103", "box name wire", "task", ["gh:100", "gh:101", "gh:102"]),
  ticket("gh:104", "focus wrap ticket wrap", "task", ["gh:102"]),
  ticket("gh:105", "layout source state hover", "task", ["gh:100", "gh:102", "gh:103"]),
];
for (const zoom of [0.5, 0.75]) {
  const layout = paintMap(glyphRepro, { width: 80, height: 30, title: "The map", selected: "gh:100", zoom }).layout;
  const merged = mergedCells(layout.edges, true);
  const broken = brokenPaths(layout.edges);
  check(
    `glyph audit map ${zoom}x: no unrelated wires share a cell (${where(merged) || "none"})`,
    merged.length === 0,
  );
  check(
    `glyph audit map ${zoom}x: every wire is one connected path (${broken.slice(0, 3).join(", ") || "none"})`,
    broken.length === 0,
  );
}

// The audit's boxed reproductions: a mutual row swap (two blockers trade rows but order
// has a cycle) and a long jump whose final approach shares the target's row.
const swapGraph: Ticket[] = [
  { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] },
  { ...ticket("gh:100", "Graph focus drag box zoom", "research"), blockedBy: [] },
  { ...ticket("gh:101", "Graph panel layout source mark mark wire", "research"), blockedBy: ["gh:100"] },
  { ...ticket("gh:102", "zoom wire cursor hover Map footer", "grilling"), blockedBy: [] },
  { ...ticket("gh:103", "box name wire", "task"), blockedBy: ["gh:102"], assignee: "someone" },
  { ...ticket("gh:104", "focus wrap ticket wrap", "research"), blockedBy: ["gh:102", "gh:101", "gh:100"], assignee: "someone" },
];
const longJumpGraph: Ticket[] = [
  { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] },
  { ...ticket("gh:100", "state wire cursor panel Map", "prototype"), blockedBy: [] },
  { ...ticket("gh:101", "panel name name box hover source", "research"), status: "closed", blockedBy: [] },
  { ...ticket("gh:102", "legend click", "prototype"), blockedBy: ["gh:100"] },
  { ...ticket("gh:103", "name focus legend source cursor", "task"), blockedBy: ["gh:102"] },
  { ...ticket("gh:104", "state refresh focus mark", "grilling"), blockedBy: ["gh:101", "gh:103"] },
  { ...ticket("gh:105", "panel state mark ticket focus click", "grilling"), blockedBy: ["gh:104"] },
  { ...ticket("gh:106", "zoom refresh state", "prototype"), blockedBy: [] },
  { ...ticket("gh:107", "source source legend anchor cursor focus", "research"), status: "closed", blockedBy: ["gh:101", "gh:103"] },
];
for (const [label, shape, selected] of [
  ["mutual row swap", swapGraph, "gh:100"],
  ["long jump tail", longJumpGraph, "gh:1"],
] as const) {
  const problems: string[] = [];
  for (const zoom of [1, 1.5, 2, 3]) {
    const layout = paintMap(shape, { width: 80, height: 30, title: "The map", selected, zoom }).layout;
    const merged = mergedCells(layout.edges, false);
    if (merged.length) problems.push(`${zoom}x ${where(merged)}`);
  }
  check(`boxed audit reproduction (${label}): no two wires share a cell (${problems.slice(0, 2).join("; ") || "none"})`, problems.length === 0);
}

// Deterministic varied maps: named shapes covering a hub, a wide fan, shared blockers,
// dependencies that skip columns and cycles, plus seeded variants, at every zoom.
function variedGraph(shape: string, seed: number): Ticket[] {
  let state = seed;
  const rnd = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const words = ["Graph", "layout", "panel", "source", "ticket", "wire", "legend"];
  const titleOf = () => {
    const count = 2 + Math.floor(rnd() * 4);
    return Array.from({ length: count }, () => words[Math.floor(rnd() * words.length)]!).join(" ");
  };
  const types: TicketType[] = ["research", "prototype", "grilling", "task"];
  const root: Ticket = { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] };
  const n = 8;
  const out: Ticket[] = [root];
  for (let i = 0; i < n; i++) {
    const id = `gh:${100 + i}`;
    let blockedBy: string[] = [];
    if (shape === "hub") {
      if (i > 0 && (i < 3 || rnd() < 0.7)) blockedBy = ["gh:100"];
      if (i > 5 && rnd() < 0.5) blockedBy.push(`gh:${104 + Math.floor(rnd() * 2)}`);
    } else if (shape === "wide fan") {
      if (i === 0) blockedBy = [];
      else if (i < 7) blockedBy = ["gh:100"];
      else blockedBy = ["gh:101", "gh:102", "gh:103", "gh:104"];
    } else if (shape === "shared blockers") {
      if (i >= 2) blockedBy = i % 2 === 0 ? ["gh:100", "gh:101"] : ["gh:101", "gh:102"];
    } else if (shape === "skipped columns") {
      if (i === 3) blockedBy = ["gh:100"];
      else if (i === 5) blockedBy = ["gh:100", "gh:103"];
      else if (i === 7) blockedBy = ["gh:102", "gh:100"];
      else if (i > 0 && i % 2 === 1) blockedBy = [`gh:${99 + i}`];
    } else if (shape === "cycles") {
      if (i === 1) blockedBy = ["gh:105"];
      if (i === 4) blockedBy = ["gh:103"];
      if (i > 0 && i !== 1 && i !== 4) blockedBy = [`gh:${99 + i}`];
      if (i === 3) blockedBy = ["gh:102", "gh:105"];
    } else {
      for (let k = 0; k < Math.min(i, 3); k++) {
        if (rnd() < 0.45) {
          const id2 = `gh:${100 + Math.floor(rnd() * i)}`;
          if (!blockedBy.includes(id2)) blockedBy.push(id2);
        }
      }
    }
    const closed = rnd() < 0.2;
    out.push({
      id,
      title: titleOf(),
      type: types[Math.floor(rnd() * types.length)]!,
      status: closed ? "closed" : "open",
      ...(closed && rnd() < 0.4 ? { outcome: "dropped" as const } : {}),
      ...(rnd() < 0.15 ? { assignee: "someone" } : {}),
      blockedBy,
    });
  }
  return out;
}

const variedFailures: string[] = [];
let variedCount = 0;
for (const shape of ["hub", "wide fan", "shared blockers", "skipped columns", "cycles", "seeded random"]) {
  for (let index = 0; index < 5; index++) {
    const map = variedGraph(shape, 700 + index * 37);
    for (const [width, height] of [
      [80, 30],
      [120, 40],
    ] as const) {
      for (const zoom of zooms) {
        variedCount++;
        const layout = paintMap(map, {
          width,
          height,
          title: "varied check",
          selected: map[1 + (index % (map.length - 1))]!.id,
          zoom,
        }).layout;
        const merged = mergedCells(layout.edges, zoom < 1);
        const broken = brokenPaths(layout.edges);
        if (merged.length || broken.length) {
          variedFailures.push(`${shape}#${index} ${width}x${height}@${zoom}x: ${where(merged) || broken.slice(0, 2).join(", ")}`);
        }
      }
    }
  }
}
check(
  `deterministic varied maps report zero merged wire cells (${variedFailures.slice(0, 2).join("; ") || `${variedCount} maps clean`})`,
  variedFailures.length === 0,
);

// A hub that leads to nine tickets opens nine rows on its border: one shared row would read
// as one arrow no matter how many dependencies leave the box.
const fan = paintMap(graph, { width: 200, height: 60, title: "fan check", selected: "gh:103", zoom: 2 }).layout;
const fanExits = fan.edges.filter((edge) => edge.from === "gh:103").map((edge) => edge.points[0]!.y);
check(`a fan leaves on a row of its own (${new Set(fanExits).size} of ${fanExits.length})`, new Set(fanExits).size === fanExits.length && fanExits.length === 9);

// The short wires keep the shape a reader already knows: out, down the lane, in. A map whose
// every wire bends twice is a map nobody follows, so the straight three-segment run stays
// the common case even when the fan is wide.
const bends = (points: Point[]) => points.filter((_point, index) => index > 0 && index < points.length - 1).length;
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
