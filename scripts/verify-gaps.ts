/**
 * The gaps between columns are sized one by one: each is as wide as its own wires need,
 * so a quiet column sits closer to its neighbour than a column with a fan. Nothing about
 * the columns, their order or the edges may move — only the x positions.
 *
 * The map below is the smallest one where the two gaps differ: one wire leaves the first
 * column, six leave the second.
 */

import { paintMap } from "../src/render.ts";
import type { LayoutNode, Ticket } from "../src/layout.ts";

const tickets: Ticket[] = [
  { id: "a", title: "Source", type: "task", status: "open", blockedBy: [] },
  { id: "b", title: "Fan", type: "task", status: "open", blockedBy: ["a"] },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `c${n}`, title: `Leaf ${n}`, type: "task" as const, status: "open" as const, blockedBy: ["b"] })),
];

const view = { width: 200, height: 40, title: "gap check", selected: "b", zoom: 1 };

/** The columns of a layout, left to right, and the width of the gap between each pair. */
function joints(nodes: LayoutNode[]) {
  const columns = new Map<number, LayoutNode[]>();
  for (const node of nodes) {
    if (node.layer < 0) continue;
    columns.set(node.layer, [...(columns.get(node.layer) ?? []), node]);
  }
  const order = [...columns.keys()].sort((x, y) => x - y);
  const starts = order.map((layer) => Math.min(...columns.get(layer)!.map((node) => node.x)));
  const widths = order.map((layer) => columns.get(layer)![0]!.w);
  return {
    order,
    count: order.length,
    gaps: order.slice(0, -1).map((_, index) => starts[index + 1]! - (starts[index]! + widths[index]!)),
    width: Math.max(...nodes.map((node) => node.x + node.w)),
    nodeW: widths[0]!,
  };
}

const layout = paintMap(tickets, view).layout;
const { order, count, gaps, width, nodeW } = joints(layout.nodes);

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

// Topology: three columns in the order the work runs, and every dependency drawn once.
check(`the map keeps its three columns (got ${count})`, count === 3);
const edges = new Set(layout.edges.map((edge) => `${edge.from}>${edge.to}`));
const wanted = new Set(["a>b", ...[1, 2, 3, 4, 5, 6].map((n) => `b>c${n}`)]);
check(
  `every dependency is still one edge (got ${edges.size}, wanted ${wanted.size})`,
  edges.size === wanted.size && [...wanted].every((key) => edges.has(key)),
);
const layerOf = new Map(layout.nodes.map((node) => [node.id, node.layer]));
check(
  "every column still sits right of its blockers",
  tickets.every((ticket) => ticket.blockedBy.every((id) => layerOf.get(id)! < layerOf.get(ticket.id)!)),
);

// The change itself: two gaps of one map, sized by their own wires.
check(`the map has two gaps (got ${gaps.length})`, gaps.length === 2);
check(`the quiet gap is narrower than the fan's (got ${gaps.join(" and ")})`, gaps[0]! < gaps[1]!);
check(
  `the map is narrower than one with equal gaps (${width} < ${count * nodeW + (count - 1) * gaps[1]!})`,
  width < count * nodeW + (count - 1) * gaps[1]!,
);
check(`every gap keeps the travel floor of 4 cells (got ${gaps.join(", ")})`, gaps.every((gap) => gap >= 4));

// The empty map, and the panel width, must not change a gap: the wires do.
const narrow = joints(paintMap(tickets, { ...view, width: 60 }).layout.nodes);
check(`a narrower panel does not squeeze the wires (got ${narrow.gaps.join(" and ")})`, narrow.gaps.join() === gaps.join());
const empty = joints(paintMap([], view).layout.nodes);
check("an empty map has no gaps to size", empty.count === 0);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
