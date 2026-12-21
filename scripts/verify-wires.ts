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
import { cellsOf, type Layout, type LayoutEdge, type Point, type Ticket, type TicketType } from "../src/layout.ts";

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
 * Cells two wires use in the same direction. Every edge has its own port cell on both
 * ends, so any two distinct edges sharing a cell in one direction is a merge. The check
 * reads the router's `cellsOf` trace and applies no exceptions of its own.
 */
function mergedCells(edges: LayoutEdge[]): Merge[] {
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
    if (keys.length >= 2) merged.push({ owner, keys });
  }
  return merged;
}

/** Re-deriving the overlap detector on known wires proves it can fail, not just pass. */
const horizontalOverlap = mergedCells([
  { from: "a", to: "b", points: [{ x: 0, y: 0 }, { x: 2, y: 0 }] },
  { from: "c", to: "d", points: [{ x: 1, y: 0 }, { x: 3, y: 0 }] },
]);
const crossing = mergedCells([
  { from: "a", to: "b", points: [{ x: 0, y: 0 }, { x: 2, y: 0 }] },
  { from: "c", to: "d", points: [{ x: 2, y: 0 }, { x: 2, y: 3 }] },
]);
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

/** Every dependency between work tickets, as blocker -> blocked. */
function workDependencies(map: Ticket[]): Array<[string, string]> {
  const work = new Map(map.filter((entry) => entry.type !== "map").map((entry) => [entry.id, entry]));
  const deps: Array<[string, string]> = [];
  for (const entry of work.values()) {
    for (const blocker of entry.blockedBy) {
      if (work.has(blocker)) deps.push([blocker, entry.id]);
    }
  }
  return deps;
}

/** A layout warning that names an omitted cyclic dependency and says it is not drawn. */
const namesOmittedDependency = (warning: string, blocker: string, blocked: string) =>
  warning.startsWith("cycle:") && warning.includes(blocker) && warning.includes(blocked) && /not drawn/i.test(warning);

/** The existing layering warning that walks the cycle path, distinct from an omitted-edge warning. */
const hasCyclePathWarning = (warnings: string[]) => warnings.some((warning) => /^cycle: .+ -> .+ -> .+/.test(warning));

/**
 * The cycle contract read through the layout: a dependency the layout's omission list
 * names has no wire and is named by a warning that says it is not drawn; every other
 * dependency between work tickets except a self-blocker has its wire; the cycle path
 * warning is still present, no two wires merge, and every wire is one path.
 */
function cycleLayoutProblems(map: Ticket[], layout: Layout, label: string, firstColumn: string[] = []): string[] {
  const problems: string[] = [];
  const merged = mergedCells(layout.edges);
  const broken = brokenPaths(layout.edges);
  if (merged.length) problems.push(`${label} merged ${merged.slice(0, 2).map((entry) => entry.owner).join(", ")}`);
  if (broken.length) problems.push(`${label} broken ${broken.slice(0, 2).join(", ")}`);
  const edges = new Set(layout.edges.map((edge) => `${edge.from}>${edge.to}`));
  const omitted = new Set(layout.omittedDependencies.map(({ from, to }) => `${from}>${to}`));
  for (const [blocker, blocked] of workDependencies(map)) {
    const key = `${blocker}>${blocked}`;
    if (!layout.byId.has(blocker) || !layout.byId.has(blocked)) {
      problems.push(`${label} missing node for ${key}`);
      continue;
    }
    if (blocker === blocked) {
      if (edges.has(key)) problems.push(`${label} routed self-blocker ${key}`);
      if (layout.warnings.some((warning) => namesOmittedDependency(warning, blocker, blocked))) {
        problems.push(`${label} added an omitted warning for self-blocker ${key}`);
      }
      continue;
    }
    if (omitted.has(key)) {
      if (edges.has(key)) problems.push(`${label} routed omitted edge ${key}`);
      if (!layout.warnings.some((warning) => namesOmittedDependency(warning, blocker, blocked))) {
        problems.push(`${label} omitted ${key} has no naming warning`);
      }
    } else if (!edges.has(key)) {
      problems.push(`${label} lost drawable edge ${key}`);
    }
  }
  if (!hasCyclePathWarning(layout.warnings)) problems.push(`${label} lost the cycle path warning`);
  for (const id of firstColumn) {
    if (layout.byId.get(id)?.layer !== 0) problems.push(`${label} ${id} is not in the first column`);
  }
  return problems;
}

// A clean cycle is a data mistake GitHub allows: two or three tickets that block each
// other. The map paints at every zoom instead of throwing, draws the directions that run
// forward between columns, and names each dependency it cannot draw because its blocker
// sits in the same or a later column.
const twoTicketCycle: Ticket[] = [
  { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] },
  ticket("gh:100", "First half of the cycle", "task", ["gh:101"]),
  ticket("gh:101", "Second half of the cycle", "task", ["gh:100"]),
];
const threeTicketCycle: Ticket[] = [
  { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] },
  ticket("gh:100", "First link in the cycle", "research", ["gh:101"]),
  ticket("gh:101", "Second link in the cycle", "grilling", ["gh:102"]),
  ticket("gh:102", "Third link in the cycle", "task", ["gh:100"]),
];
const mixedCycle: Ticket[] = [
  { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] },
  ticket("gh:100", "First half of the cycle", "task", ["gh:101"]),
  ticket("gh:101", "Second half of the cycle", "task", ["gh:100"]),
  ticket("gh:102", "Independent ticket in the first column", "task"),
  ticket("gh:103", "Ticket blocked by the independent one", "task", ["gh:102"]),
];

const cycleZooms = [0.5, 0.75, 1, 1.5, 2, 3] as const;

function checkCycleMaps(label: string, map: Ticket[], firstColumn: string[] = []) {
  const problems: string[] = [];
  for (const zoom of cycleZooms) {
    let painting: ReturnType<typeof paintMap>;
    try {
      painting = paintMap(map, { width: 120, height: 36, title: label, selected: map[1]!.id, zoom });
    } catch (error) {
      problems.push(`${zoom}x threw: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    problems.push(...cycleLayoutProblems(map, painting.layout, `${zoom}x`, firstColumn));
  }
  check(`${label} paints at the mark levels and every box zoom (${problems.slice(0, 3).join("; ") || "clean"})`, problems.length === 0);
}

checkCycleMaps("clean two-ticket cycle", twoTicketCycle);
checkCycleMaps("clean three-ticket cycle", threeTicketCycle);
checkCycleMaps("cycle beside a first-column ticket", mixedCycle, ["gh:102"]);

// A self-blocker keeps its existing layering warning and draws no wire: it does not gain
// the omitted-dependency naming warning, which belongs to cyclic dependencies between
// tickets.
const selfBlocked: Ticket[] = [
  { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] },
  ticket("gh:100", "Self blocked ticket", "task", ["gh:100"]),
  ticket("gh:101", "Follow-up ticket", "task", ["gh:100"]),
];
const selfBlockerProblems: string[] = [];
for (const zoom of cycleZooms) {
  let painting: ReturnType<typeof paintMap>;
  try {
    painting = paintMap(selfBlocked, { width: 120, height: 36, title: "self blocker", selected: "gh:100", zoom });
  } catch (error) {
    selfBlockerProblems.push(`${zoom}x threw: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  const layout = painting.layout;
  if (layout.edges.some((edge) => edge.from === "gh:100" && edge.to === "gh:100")) {
    selfBlockerProblems.push(`${zoom}x routed the self-blocker`);
  }
  if (layout.omittedDependencies.some(({ from, to }) => from === "gh:100" && to === "gh:100")) {
    selfBlockerProblems.push(`${zoom}x listed the self-blocker as omitted`);
  }
  const addedWarning = layout.warnings.find((warning) => namesOmittedDependency(warning, "gh:100", "gh:100"));
  if (addedWarning) selfBlockerProblems.push(`${zoom}x added an omitted warning for the self-blocker: ${addedWarning}`);
  if (!layout.warnings.includes("cycle: gh:100 -> gh:100")) {
    selfBlockerProblems.push(`${zoom}x lost the existing self-blocker cycle warning (got ${layout.warnings.join("; ") || "none"})`);
  }
  if (!layout.edges.some((edge) => edge.from === "gh:100" && edge.to === "gh:101")) {
    selfBlockerProblems.push(`${zoom}x lost the drawable edge gh:100>gh:101`);
  }
}
check(
  `a self-blocker keeps its existing warning, draws no wire and adds no omitted warning (${selfBlockerProblems.slice(0, 2).join("; ") || "clean"})`,
  selfBlockerProblems.length === 0,
);

// The omitted-dependency warning is a layout warning like any other, so the painted
// frame's warning row carries it beside the existing cycle path warning.
const cycleWarningProblems: string[] = [];
for (const [label, map] of [
  ["two-ticket cycle", twoTicketCycle],
  ["three-ticket cycle", threeTicketCycle],
  ["mixed cycle", mixedCycle],
] as const) {
  const height = 44;
  let painting: ReturnType<typeof paintMap>;
  try {
    painting = paintMap(map, { width: 180, height, title: "cycle warnings", selected: map[1]!.id, zoom: 1 });
  } catch (error) {
    cycleWarningProblems.push(`${label} threw: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  const row = painting.rows[height - 2] ?? "";
  const omitted = painting.layout.omittedDependencies;
  if (omitted.length === 0) cycleWarningProblems.push(`${label} has no omitted dependency`);
  for (const { from: blocker, to: blocked } of omitted) {
    const warning = painting.layout.warnings.find((entry) => namesOmittedDependency(entry, blocker, blocked));
    if (!warning) {
      cycleWarningProblems.push(`${label} has no naming warning for ${blocker}>${blocked}`);
      continue;
    }
    if (!row.includes(warning)) cycleWarningProblems.push(`${label} warning row lacks "${warning}" (got "${row.trim()}")`);
  }
  if (!hasCyclePathWarning(painting.layout.warnings)) cycleWarningProblems.push(`${label} lost the cycle path warning`);
}
check(
  `each omitted cyclic dependency warning reaches the painted warning row (${cycleWarningProblems.slice(0, 2).join("; ") || "clean"})`,
  cycleWarningProblems.length === 0,
);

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
    const merged = mergedCells(layout.edges);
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
// distinct wires stays apart, and each wire is one piece.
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
  const merged = mergedCells(layout.edges);
  const broken = brokenPaths(layout.edges);
  check(
    `glyph audit map ${zoom}x: no two wires share a cell (${where(merged) || "none"})`,
    merged.length === 0,
  );
  check(
    `glyph audit map ${zoom}x: every wire is one connected path (${broken.slice(0, 3).join(", ") || "none"})`,
    broken.length === 0,
  );
}

// The audit's overview reproduction, reduced to twelve work tickets with eighteen
// dependencies: gap 2 fills with span-1 wires that need to bend, and every existing row
// is already taken by another wire's port run. It used to throw after twelve gap
// widenings at 0.5x and 0.75x.
const overviewDag: Ticket[] = [
  { id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] },
  { id: "gh:102", title: "Ticket 2 name long ", type: "task", status: "open", blockedBy: [] },
  { id: "gh:103", title: "Ticket 3 name long ", type: "task", status: "closed", blockedBy: [] },
  { id: "gh:104", title: "Ticket 4 name long long long ", type: "prototype", status: "closed", blockedBy: [] },
  { id: "gh:105", title: "Ticket 5 name ", type: "research", status: "closed", blockedBy: ["gh:104"] },
  { id: "gh:107", title: "Ticket 7 name ", type: "grilling", status: "open", assignee: "someone", blockedBy: ["gh:102"] },
  { id: "gh:108", title: "Ticket 8 name ", type: "prototype", status: "open", blockedBy: ["gh:105"] },
  { id: "gh:109", title: "Ticket 9 name long long long ", type: "task", status: "open", blockedBy: ["gh:103", "gh:107", "gh:108"] },
  { id: "gh:110", title: "Ticket 10 name long long long ", type: "grilling", status: "open", blockedBy: ["gh:103", "gh:107", "gh:108"] },
  { id: "gh:111", title: "Ticket 11 name long ", type: "research", status: "closed", blockedBy: ["gh:103", "gh:110", "gh:102"] },
  { id: "gh:113", title: "Ticket 13 name long long ", type: "research", status: "open", blockedBy: [] },
  { id: "gh:114", title: "Ticket 14 name long long long ", type: "prototype", status: "open", blockedBy: ["gh:103", "gh:111"] },
  { id: "gh:115", title: "Ticket 15 name ", type: "task", status: "open", blockedBy: ["gh:102", "gh:107", "gh:108", "gh:104"] },
];
const overviewDeps = overviewDag.flatMap((entry) =>
  entry.blockedBy.filter((id) => overviewDag.some((other) => other.id === id)).map((blocker) => `${blocker}>${entry.id}`),
);
const overviewFailures: string[] = [];
for (const zoom of [0.5, 0.75] as const) {
  try {
    const layout = paintMap(overviewDag, { width: 140, height: 40, title: "fuzz", selected: "gh:102", zoom }).layout;
    const merged = mergedCells(layout.edges);
    const broken = brokenPaths(layout.edges);
    const wired = layout.edges.map((edge) => `${edge.from}>${edge.to}`);
    const missing = overviewDeps.filter((key) => !wired.includes(key));
    const nodeBottom = Math.max(...layout.nodes.map((node) => node.y + node.h));
    const wireBottom = Math.max(...layout.edges.flatMap((edge) => edge.points.map((point) => point.y + 1)));
    const usesGrownRow = layout.edges.some((edge) => edge.points.some((point) => point.y >= nodeBottom));
    const shortGrown = layout.edges.some((edge) => {
      const from = layout.byId.get(edge.from);
      const to = layout.byId.get(edge.to);
      return from !== undefined && to !== undefined && to.layer - from.layer === 1 && edge.points.some((point) => point.y >= nodeBottom);
    });
    const problems: string[] = [];
    if (merged.length) problems.push(`merged ${where(merged)}`);
    if (broken.length) problems.push(`broken ${broken.slice(0, 2).join(", ")}`);
    if (overviewDeps.length !== 18 || missing.length || wired.length !== overviewDeps.length || new Set(wired).size !== wired.length) {
      problems.push(`wires ${wired.length}/${overviewDeps.length}${missing.length ? ` missing ${missing.slice(0, 2).join(", ")}` : ""}`);
    }
    if (layout.height < nodeBottom || wireBottom > layout.height) {
      problems.push(`height ${layout.height} excludes wire bottom ${wireBottom} (nodes ${nodeBottom})`);
    }
    if (!usesGrownRow || !shortGrown) problems.push(`no grown row used by a short wire (nodes ${nodeBottom}, height ${layout.height})`);
    if (problems.length) overviewFailures.push(`${zoom}x: ${problems.join("; ")}`);
  } catch (error) {
    overviewFailures.push(`${zoom}x threw: ${error instanceof Error ? error.message : String(error)}`);
  }
}
check(
  `overview-scale map paints at 0.5x and 0.75x with grown rows and every wire intact (${overviewFailures.join(" | ") || "none"})`,
  overviewFailures.length === 0,
);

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
    const merged = mergedCells(layout.edges);
    if (merged.length) problems.push(`${zoom}x ${where(merged)}`);
  }
  check(`boxed audit reproduction (${label}): no two wires share a cell (${problems.slice(0, 2).join("; ") || "none"})`, problems.length === 0);
}

// Dense maps whose exits and entries share rows: row swaps force wires to bend through
// spare lanes and rows, and gap widening has to hold them all without merging two runs.
function denseGraph(seed: number, n: number, density: number): Ticket[] {
  let state = seed;
  const rnd = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const types: TicketType[] = ["research", "prototype", "grilling", "task"];
  const out: Ticket[] = [{ id: "gh:1", title: "The map", type: "map", status: "open", blockedBy: [] }];
  for (let i = 0; i < n; i++) {
    const blockedBy: string[] = [];
    for (let j = 0; j < i; j++) {
      if (rnd() < density) blockedBy.push(`gh:${100 + j}`);
    }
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

const dependencyCount = (map: Ticket[]) =>
  map
    .filter((entry) => entry.type !== "map")
    .reduce((sum, entry) => sum + entry.blockedBy.filter((id) => map.some((other) => other.id === id)).length, 0);

const denseProblems: string[] = [];
for (const [label, seed, n, density, zoomsFor] of [
  ["glyph dense map", 122, 28, 0.29, [0.5, 0.75]],
  ["boxed dense map", 123, 29, 0.36, [1, 2]],
  ["glyph dense map 2", 174, 30, 0.43, [0.5, 0.75]],
] as const) {
  const map = denseGraph(seed * 97, n, density);
  for (const zoom of zoomsFor) {
    const layout = paintMap(map, { width: 120, height: 40, title: "dense check", selected: "gh:100", zoom }).layout;
    const merged = mergedCells(layout.edges);
    const broken = brokenPaths(layout.edges);
    if (merged.length || broken.length || layout.edges.length !== dependencyCount(map)) {
      denseProblems.push(
        `${label} ${zoom}x: ${merged.length ? where(merged) : broken.join(", ") || `${layout.edges.length}/${dependencyCount(map)} wires`}`,
      );
    }
  }
}
check(
  `dense maps route every wire as its own line (${denseProblems.slice(0, 2).join("; ") || "none"})`,
  denseProblems.length === 0,
);

// The span-1 stress shape: twelve sources feed twelve dependents through one gap, so the
// gap fills with row swaps and every bend has to be found within the widening rounds. The
// older router gave up after twelve rounds and laid the blocked wire over another one.
const spanTickets: Ticket[] = [];
for (let i = 0; i < 12; i++) spanTickets.push(ticket(`a${i}`, `Source ${i}`, "task"));
for (let j = 0; j < 12; j++) {
  const blockedBy: string[] = [];
  for (let i = 0; i < 12; i++) if (((i * 7 + j * 3 + i * j) % 10) / 10 < 0.5) blockedBy.push(`a${i}`);
  spanTickets.push(ticket(`b${j}`, `Target ${j}`, "task", blockedBy));
}
const spanLayout = paintMap(spanTickets, { width: 120, height: 40, title: "span check", selected: "a0", zoom: 0.5 }).layout;
const spanMerged = mergedCells(spanLayout.edges);
const spanBroken = brokenPaths(spanLayout.edges);
check(
  `a dense span-1 map routes every wire after repeated gap widening (${where(spanMerged) || spanBroken.slice(0, 2).join(", ") || "none"})`,
  spanMerged.length === 0 && spanBroken.length === 0 && spanLayout.edges.length === dependencyCount(spanTickets),
);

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
const variedCycleFailures: string[] = [];
let variedCount = 0;
let variedCycleCount = 0;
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
        const merged = mergedCells(layout.edges);
        const broken = brokenPaths(layout.edges);
        if (merged.length || broken.length) {
          variedFailures.push(`${shape}#${index} ${width}x${height}@${zoom}x: ${where(merged) || broken.slice(0, 2).join(", ")}`);
        }
        if (shape === "cycles") {
          variedCycleCount++;
          variedCycleFailures.push(...cycleLayoutProblems(map, layout, `cycles#${index} ${width}x${height}@${zoom}x`));
        }
      }
    }
  }
}
check(
  `deterministic varied maps report zero merged wire cells (${variedFailures.slice(0, 2).join("; ") || `${variedCount} maps clean`})`,
  variedFailures.length === 0,
);
check(
  `varied cycle maps wire every forward dependency and name every omitted one (${variedCycleFailures.slice(0, 2).join("; ") || `${variedCycleCount} cycle maps clean`})`,
  variedCycleCount > 0 && variedCycleFailures.length === 0,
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
