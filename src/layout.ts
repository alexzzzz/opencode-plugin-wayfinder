/**
 * Layered layout for a wayfinder graph.
 *
 * Layers run left to right by dependency order: a ticket sits right of every blocker, and
 * as late as its own dependents allow, so a fan of wires stays short. Rows inside a layer
 * are ordered by the barycenter of the neighbours that connect to them, so edges between
 * adjacent layers stay short.
 *
 * Pure data in, pure data out: no terminal, no renderer. The renderer decides how
 * much of the result fits.
 */

import { ticketWarning } from "./map.ts";

export type TicketType = "research" | "prototype" | "grilling" | "task" | "map";

export interface Ticket {
  id: string;
  title: string;
  type: TicketType;
  status: "open" | "closed";
  /**
   * How a closed ticket ended. GitHub's `stateReason` says `NOT_PLANNED` for a ticket
   * closed without the work; a source that cannot tell leaves it out, and the map
   * reads a closed ticket as done.
   */
  outcome?: "completed" | "dropped";
  assignee?: string;
  blockedBy: string[];
  /** Set by the GitHub source. */
  url?: string;
  warnings?: string[];
}

/**
 * What a ticket hangs off. Only blockers block: the map owns every ticket, which is
 * true of all of them and says nothing, so containment is not an edge and does not
 * shape the columns.
 */
export function upstreamOf(ticket: Ticket): string[] {
  return ticket.blockedBy;
}

export interface Point {
  x: number;
  y: number;
}

/** The directions one routed wire uses in a cell. */
export interface CellTrace {
  h: boolean;
  v: boolean;
}

/**
 * The cells a path covers, with the directions the path uses in each one. This is the
 * router's own notion of occupancy: the layout claims cells through it and the wire
 * check reads the same trace, so a change here changes both sides at once.
 */
export function cellsOf(points: Point[]): Map<string, CellTrace> {
  const cells = new Map<string, CellTrace>();
  const add = (x: number, y: number, h: boolean, v: boolean) => {
    const key = `${x},${y}`;
    const cell = cells.get(key) ?? { h: false, v: false };
    cells.set(key, { h: cell.h || h, v: cell.v || v });
  };
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (a.y === b.y && a.x === b.x) continue;
    if (a.y === b.y) {
      for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) add(x, a.y, true, false);
    } else {
      for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) add(a.x, y, false, true);
    }
  }
  return cells;
}

export interface LayoutNode {
  id: string;
  layer: number;
  order: number;
  /** Top-left corner of the node box. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Cell the incoming edge enters from the left. */
  inPort: Point;
  /** Cell the outgoing edge leaves to the right. */
  outPort: Point;
}

export interface LayoutEdge {
  from: string;
  to: string;
  /**
   * A jump crosses at least one whole column. In a box map its wire turns at the first
   * row that column leaves empty, runs along it past the boxes it has nothing to do with,
   * and turns back into the target, so it never pierces a box and stays as short as the
   * boxes allow.
   */
  jump?: boolean;
  points: Point[];
}

export interface LayoutOptions {
  nodeW: number;
  nodeH: number;
  rowGap: number;
  /**
   * The narrowest a gap may be, in cells: the travel a column wants before the next one.
   * A gap is never narrower than this and is otherwise as wide as its own wires need, so
   * two gaps of one map may differ.
   */
  minColGap: number;
  /** Rows one box needs, when it differs from `nodeH`; the rows below it move down. */
  heightOf?: (id: string) => number;
  /**
   * A bordered node is a frame with ports on its border. A node without a border — a
   * mark or a label — is text, so its ports sit in the free cells on either side of it.
   * Defaults to `nodeW > 1`.
   */
  bordered?: boolean;
}

export interface Layout {
  nodes: LayoutNode[];
  byId: Map<string, LayoutNode>;
  edges: LayoutEdge[];
  layers: LayoutNode[][];
  width: number;
  height: number;
  warnings: string[];
}

/** One cell per ticket: what the map looks like when it is zoomed out. */
export const GLYPH_LAYOUT: LayoutOptions = { nodeW: 1, nodeH: 1, rowGap: 1, minColGap: 10 };

/** A ticket's id as the map writes it: the tracker prefix is noise on a box border. */
export function shortId(id: string): string {
  return id.replace(/^gh:/, "#");
}

/**
 * Layering, tolerant of cycles and of blockers that are not in the set.
 *
 * Longest path from the sources gives every ticket its earliest column: one right of its
 * deepest blocker. That column is not the one a reader wants. A ticket that unblocks a
 * whole fan sits as far left as its own blockers allow, and every wire of the fan then
 * has to cross the columns in between; one column to the right and nine long wires
 * become nine short ones, at the cost of one longer wire into that ticket.
 *
 * So the layers are pulled right afterwards: a ticket takes the latest column its first
 * dependent leaves free, a ticket that unblocks nothing keeps the column it has, because
 * a sink pulled right says "take this last" about work that nothing waits for. The
 * columns that no ticket ends up in are dropped, so an empty column costs no gap.
 */
function assignLayers(tickets: Map<string, Ticket>, warnings: string[]): Map<string, number> {
  const depth = new Map<string, number>();
  const state = new Map<string, 1 | 2>();

  const visit = (id: string, path: string[]): number => {
    const seen = state.get(id);
    if (seen === 2) return depth.get(id)!;
    if (seen === 1) {
      warnings.push(`cycle: ${[...path, id].join(" -> ")}`);
      return 0;
    }
    state.set(id, 1);
    let level = 0;
    for (const blocker of upstreamOf(tickets.get(id)!)) {
      if (!tickets.has(blocker)) {
        warnings.push(`unknown blocker "${blocker}" on ${id}`);
        continue;
      }
      level = Math.max(level, visit(blocker, [...path, id]) + 1);
    }
    state.set(id, 2);
    depth.set(id, level);
    return level;
  };

  for (const id of tickets.keys()) visit(id, []);

  const dependents = new Map<string, string[]>(tickets.keys().toArray().map((id) => [id, []]));
  for (const ticket of tickets.values()) {
    for (const blocker of upstreamOf(ticket)) {
      if (blocker !== ticket.id && dependents.has(blocker)) dependents.get(blocker)!.push(ticket.id);
    }
  }

  const layer = new Map(depth);
  // Deepest first: a ticket is placed after the tickets that wait for it are final, and an
  // edge always runs from a shallower column to a deeper one, so this is a reverse order.
  const order = [...depth.keys()].sort((a, b) => depth.get(b)! - depth.get(a)!);
  for (const id of order) {
    const next = dependents.get(id)!;
    if (!next.length) continue;
    const latest = Math.min(...next.map((dependent) => layer.get(dependent)! - 1));
    if (latest > depth.get(id)!) layer.set(id, latest);
  }

  const used = [...new Set(layer.values())].sort((a, b) => a - b);
  const compact = new Map(used.map((value, index) => [value, index]));
  for (const [id, value] of layer) layer.set(id, compact.get(value)!);
  return layer;
}

/**
 * Barycenter ordering: reorder each layer by the mean row of the nodes connected
 * to it in the layer to its left, then in the layer to its right, alternating.
 * Four sweeps is enough for this size; more only moves ties around.
 */
function orderLayers(tickets: Map<string, Ticket>, layerOf: Map<string, number>, layerCount: number) {
  const layers: string[][] = Array.from({ length: layerCount + 1 }, () => []);
  for (const id of tickets.keys()) layers[layerOf.get(id)!].push(id);

  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const ticket of tickets.values()) {
    preds.set(ticket.id, upstreamOf(ticket).filter((b) => tickets.has(b)));
    if (!succs.has(ticket.id)) succs.set(ticket.id, []);
  }
  for (const ticket of tickets.values()) {
    for (const blocker of preds.get(ticket.id)!) {
      succs.get(blocker)!.push(ticket.id);
    }
  }

  const rowOf = new Map<string, number>();
  const reindex = (ids: string[]) => ids.forEach((id, index) => rowOf.set(id, index));

  layers.forEach(reindex);

  const barycenter = (ids: string[], neighbours: Map<string, string[]>) => {
    const scored = ids.map((id, index) => {
      const links = (neighbours.get(id) ?? []).filter((n) => rowOf.has(n));
      const score = links.length
        ? links.reduce((sum, n) => sum + rowOf.get(n)!, 0) / links.length
        : index;
      return { id, score, index };
    });
    scored.sort((a, b) => a.score - b.score || a.index - b.index);
    return scored.map((entry) => entry.id);
  };

  for (let sweep = 0; sweep < 4; sweep++) {
    if (sweep % 2 === 0) {
      for (let i = 1; i < layers.length; i++) {
        layers[i] = barycenter(layers[i], preds);
        reindex(layers[i]);
      }
    } else {
      for (let i = layers.length - 2; i >= 0; i--) {
        layers[i] = barycenter(layers[i], succs);
        reindex(layers[i]);
      }
    }
  }
  return layers;
}

/** The columns of a map, before any node is placed in one. */
interface Columns {
  /** The map cards, drawn in the row above the columns. */
  banner: Ticket[];
  work: Ticket[];
  workById: Map<string, Ticket>;
  layerOf: Map<string, number>;
  /** The ticket ids of each column, left to right. */
  layers: string[][];
  /** How many wires cross each gap between column `gap` and the next. */
  crossingCount: Map<number, number>;
  /** How wide the exit reference leaving through column `gap` is, in cells. */
  exitLead: Map<number, number>;
  warnings: string[];
}

/**
 * Layering and ordering, and the wires each gap will have to hold. Everything here follows
 * from the dependencies alone, so a caller can size a gap or a row before any node has a
 * position — which is what lets the box layout stop building a throwaway layout for it.
 */
function columnsOf(tickets: Ticket[]): Columns {
  const warnings: string[] = [];
  for (const ticket of tickets) {
    for (const warning of ticket.warnings ?? []) {
      warnings.push(ticketWarning(ticket, warning));
    }
  }

  // The map is the frame of the graph, not a node in it: it is drawn as one card above
  // the columns, takes no column of its own, and carries no edges, because "this
  // ticket belongs to this map" is true of every ticket on the screen.
  const banner = tickets.filter((ticket) => ticket.type === "map");
  const work = tickets.filter((ticket) => ticket.type !== "map");
  const workById = new Map(work.map((ticket) => [ticket.id, ticket]));

  const layerOf = assignLayers(workById, warnings);
  const layerCount = Math.max(0, ...layerOf.values());
  const layers = orderLayers(workById, layerOf, layerCount);

  // How many wires cross each gap, and how wide the reference leaving through it is. Both
  // follow from the columns alone, and the counts are the ones the router will route: a
  // gap holds its own lanes, not the busiest gap's. That is what lets a quiet column sit
  // closer to its neighbour than a column with a fan, without touching a single wire.
  const crossingCount = new Map<number, number>();
  const exitLead = new Map<number, number>();
  for (const ticket of work) {
    const to = layerOf.get(ticket.id)!;
    for (const blockerId of upstreamOf(ticket)) {
      const from = layerOf.get(blockerId);
      if (from === undefined || from >= to) continue;
      for (let gap = from; gap < to; gap++) crossingCount.set(gap, (crossingCount.get(gap) ?? 0) + 1);
      // The box that unblocks writes the target's id on its exit (`#397▸`), so the first
      // gap of every wire holds one reference, as wide as the id it names.
      exitLead.set(from, Math.max(exitLead.get(from) ?? 0, shortId(ticket.id).length + 1));
    }
  }

  return { banner, work, workById, layerOf, layers, crossingCount, exitLead, warnings };
}

/**
 * The columns of a map, for a caller that has to size something before anything is drawn:
 * the rows a box map spends on its tallest column, and the warnings it shows.
 */
export function measureColumns(tickets: Ticket[]): { layers: string[][]; warnings: string[] } {
  const columns = columnsOf(tickets);
  return { layers: columns.layers, warnings: columns.warnings };
}

export function layoutGraph(tickets: Ticket[], options: LayoutOptions): Layout {
  const columns = columnsOf(tickets);
  const { banner, workById, layers, crossingCount, exitLead } = columns;
  const baseWarnings = columns.warnings;

  const attempt = (extra: number[]): { layout: Layout; failed: number[] } => {
    const warnings = [...baseWarnings];
    const nodes: LayoutNode[] = [];
    // A box opens its border to a connector, so the edge lands on the frame cell and
    // the junction reads ├ or ┤; a mark or a label has no border, so the line stops in the
    // free cell beside it and the arrowhead goes in that cell.
    const bordered = options.bordered ?? options.nodeW > 1;
    const inset = bordered ? 0 : 1;
    const heightOf = (id: string) => Math.max(1, Math.round(options.heightOf?.(id) ?? options.nodeH));

    const leadOf = (gap: number) => (bordered ? (exitLead.get(gap) ?? 0) : 0);

    // A bordered gap holds one lane per wire, the exit reference, and a column or two the
    // router bends a wire through; a map of marks holds the same lanes and spare columns,
    // because a wire that bends there must not fold onto another wire either. A gap that
    // cannot route its wires without sharing a cell widens by one spare column on each
    // side and routes again.
    const minColGap = Math.max(1, Math.round(options.minColGap));
    const gapOf = (gap: number) => {
      const room = leadOf(gap) + (crossingCount.get(gap) ?? 0);
      const added = extra[gap] ?? 0;
      return Math.max(minColGap, room + (bordered ? 3 : 4) + 2 * added);
    };

    // Where each column starts. The gaps are not equal, so the columns are placed by the
    // running sum of the widths rather than by a stride.
    const left: number[] = [];
    let after = 0;
    for (let layer = 0; layer < layers.length; layer++) {
      left.push(after);
      after += options.nodeW + gapOf(layer);
    }
    const layerX = (layer: number) => left[layer] ?? after;

    // The banner sits in the first row, and the columns start under it. A banner card is
    // as wide as a node and keeps the first gap's travel between two of them.
    const bannerStride = options.nodeW + gapOf(0);
    let layerTop = 0;
    banner.forEach((ticket, order) => {
      const h = heightOf(ticket.id);
      const middle = Math.floor(h / 2);
      nodes.push({
        id: ticket.id,
        layer: -1,
        order,
        x: order * bannerStride,
        y: 0,
        w: options.nodeW,
        h,
        inPort: { x: order * bannerStride - inset, y: middle },
        outPort: { x: order * bannerStride + options.nodeW - 1 + inset, y: middle },
      });
      layerTop = Math.max(layerTop, h + options.rowGap);
    });

    for (let depth = 0; depth < layers.length; depth++) {
      let cursor = layerTop;
      const x = layerX(depth);
      layers[depth].forEach((id, order) => {
        const h = heightOf(id);
        const middle = cursor + Math.floor(h / 2);
        nodes.push({
          id,
          layer: depth,
          order,
          x,
          y: cursor,
          w: options.nodeW,
          h,
          inPort: { x: x - inset, y: middle },
          outPort: { x: x + options.nodeW - 1 + inset, y: middle },
        });
        cursor += h + options.rowGap;
      });
    }

    const byId = new Map(nodes.map((node) => [node.id, node]));
    const edges: LayoutEdge[] = [];
    const width = nodes.length ? Math.max(...nodes.map((n) => n.x + n.w)) : 0;
    const height = nodes.length ? Math.max(...nodes.map((n) => n.y + n.h)) : 0;

    /** One wire, between the two ports it is drawn from and to. */
    interface Route {
      key: string;
      blocker: LayoutNode;
      node: LayoutNode;
      out: Point;
      port: Point;
    }

    /**
     * A port per edge, on both borders. A single port per box merges every line that
     * touches it into one cell, and a reader cannot tell three blockers from one: so
     * each edge gets its own row, blockers on the left border and dependents on the
     * right, spread from the middle of the body outwards.
     */
    const inPorts = new Map<string, Point>();
    const outPorts = new Map<string, Point>();
    const incoming = new Map<string, LayoutNode[]>();
    const outgoing = new Map<string, LayoutNode[]>();
    for (const node of nodes) {
      if (node.layer < 0) continue;
      for (const blockerId of upstreamOf(workById.get(node.id)!)) {
        const blocker = byId.get(blockerId);
        if (!blocker || blocker.layer < 0 || blocker === node) continue;
        incoming.set(node.id, [...(incoming.get(node.id) ?? []), blocker]);
        outgoing.set(blocker.id, [...(outgoing.get(blocker.id) ?? []), node]);
      }
    }
    const place = (node: LayoutNode, others: LayoutNode[], x: number, into: Map<string, Point>) => {
      const top = node.y + 1;
      const bottom = Math.max(top, node.y + node.h - 2);
      const middle = Math.floor((top + bottom) / 2);
      // Rows run top to bottom in the same order as the boxes they lead to, so two edges
      // of one box never have to cross: the upper target leaves above the lower one.
      const start = middle - Math.floor((others.length - 1) / 2);
      [...others]
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .forEach((other, index) => {
          const row = Math.min(bottom, Math.max(top, start + index));
          into.set(`${node.id}|${other.id}`, { x, y: row });
        });
    };
    // Only a box has rows to spread across: a glyph is one cell and every wire that touches
    // it lands on that cell, so its own in/out port is already the only honest answer.
    if (bordered) {
      for (const [id, blockers] of incoming) {
        const node = byId.get(id)!;
        place(node, blockers, node.x - inset, inPorts);
      }
      for (const [id, targets] of outgoing) {
        const node = byId.get(id)!;
        place(node, targets, node.x + node.w - 1 + inset, outPorts);
      }
    }
    const portOf = (node: LayoutNode, blocker: LayoutNode): Point => inPorts.get(`${node.id}|${blocker.id}`) ?? node.inPort;
    const exitOf = (node: LayoutNode, blocker: LayoutNode): Point => outPorts.get(`${node.id}|${blocker.id}`) ?? node.outPort;

    const routes: Route[] = [];
    for (const node of nodes) {
      if (node.layer < 0) continue;
      for (const blockerId of upstreamOf(workById.get(node.id)!)) {
        const blocker = byId.get(blockerId);
        if (!blocker || blocker.layer < 0 || blocker === node) continue;
        routes.push({ key: `${blocker.id}>${node.id}`, blocker, node, out: exitOf(blocker, node), port: portOf(node, blocker) });
      }
    }

    // Which wires cross which gap: a wire that skips columns crosses every gap on the way,
    // and the gap has to hold all of them.
    const crossing = new Map<number, Route[]>();
    for (const route of routes) {
      for (let gap = route.blocker.layer; gap < route.node.layer; gap++) {
        crossing.set(gap, [...(crossing.get(gap) ?? []), route]);
      }
    }

    /**
     * Column order inside one gap. A wire leaves on its source port's row in the gap of
     * its blocker and enters on its target port's row in the gap before its target, so
     * only those two runs constrain a lane here. A wire that merely passes through the
     * gap on its way across columns has no port run on either row. If another wire's exit
     * runs along the row this wire enters on, the two runs merge unless the exit lane
     * stands left of the entry lane: so the columns are ordered by that rule first and by
     * target row second. A cycle of rows has no such order, and there a wire bends instead.
     */
    const orderLanes = (list: Route[], gap: number): Route[] => {
      const byKey = new Map(list.map((route) => [route.key, route]));
      // `needs`: the wires that have to stand left of this one.
      const needs = new Map<string, Set<string>>(list.map((route) => [route.key, new Set<string>()]));
      for (const a of list) {
        if (a.blocker.layer !== gap) continue;
        for (const b of list) {
          if (a !== b && b.node.layer - 1 === gap && a.out.y === b.port.y) needs.get(b.key)!.add(a.key);
        }
      }
      const remaining = new Set(list.map((route) => route.key));
      const ordered: Route[] = [];
      while (remaining.size) {
        let pick: string | undefined;
        for (const key of remaining) {
          if (![...needs.get(key)!].some((left) => remaining.has(left))) {
            pick = key;
            break;
          }
        }
        // Rows that point at each other cannot be ordered: the router bends one of them.
        if (pick === undefined) pick = remaining.values().next().value as string;
        remaining.delete(pick);
        ordered.push(byKey.get(pick)!);
      }
      return ordered;
    };

    const laneOf = new Map<string, number>();
    const lanesIn = new Map<number, number>();
    for (const [gap, list] of crossing) {
      const sorted = [...list].sort((a, b) => a.port.y - b.port.y || a.out.y - b.out.y || (a.key < b.key ? -1 : 1));
      const ordered = orderLanes(sorted, gap);
      lanesIn.set(gap, ordered.length);
      ordered.forEach((route, index) => laneOf.set(`${gap}|${route.key}`, index));
    }

    // Where a gap starts, where its lanes run, and where a wire that has to bend finds the
    // columns it bends in. The first cells of a gap carry the outgoing reference (`#397▸`),
    // so no lane may sit there, and the last cell before the next box is its border, so a
    // bend stops short of it. Glyphs carry no reference: they keep a spare column before
    // their lanes too, so a bend can pass on either side of the lanes.
    const gapStart = (gap: number) => layerX(gap) + options.nodeW;
    const leftSpareOf = (gap: number) => 1 + (extra[gap] ?? 0);
    const leftStartOf = (gap: number) => gapStart(gap) + (bordered ? leadOf(gap) : 1);
    const laneX = (gap: number, index: number) => leftStartOf(gap) + leftSpareOf(gap) + index;
    const leftBendXs = (gap: number) => {
      const start = leftStartOf(gap);
      return Array.from({ length: leftSpareOf(gap) }, (_, index) => start + index);
    };
    const rightBendXs = (gap: number) => {
      const columns: number[] = [];
      const last = layerX(gap + 1) - 1;
      const start = laneX(gap, lanesIn.get(gap) ?? 0);
      for (let column = start; column <= last; column++) columns.push(column);
      return columns;
    };
    const failedGaps = new Set<number>();

    /**
     * The router. One rule holds the map together: two wires never share a cell in the same
     * direction. Two wires in one cell collapse into a single line, and a map that shows a
     * connection that is not there is worse than a map that is wide. A crossing — one wire
     * horizontal, the other vertical, in one cell — stays allowed, because a crossing still
     * reads as two wires meeting, which is the truth. A glyph is one row with one port cell
     * per side, so the wires that fan out of one ticket or collect into it necessarily meet
     * in that port cell; those edges may share it, and everything else is held apart.
     */
    const routeByKey = new Map(routes.map((route) => [route.key, route]));
    const occupancy = new Map<string, { h: Set<string>; v: Set<string> }>();
    /**
     * A glyph node has one port cell per side, so wires that leave the same ticket or
     * enter the same ticket share the run from that port to their own lane; that overlap
     * is the node's own port, not a merged line. Everywhere else a cell belongs to one
     * wire only.
     */
    const sharesPort = (route: Route, other: Route, key: string, direction: "h" | "v") => {
      if (bordered || direction !== "h") return false;
      const comma = key.indexOf(",");
      const x = Number(key.slice(0, comma));
      const y = Number(key.slice(comma + 1));
      if (route.blocker.id === other.blocker.id && y === route.out.y) {
        const gap = route.blocker.layer;
        const lane = laneX(gap, laneOf.get(`${gap}|${route.key}`) ?? 0);
        if (x >= Math.min(route.out.x, lane) && x <= Math.max(route.out.x, lane)) return true;
      }
      if (route.node.id === other.node.id && y === route.port.y) {
        const gap = route.node.layer - 1;
        const lane = laneX(gap, laneOf.get(`${gap}|${route.key}`) ?? 0);
        if (x >= Math.min(lane, route.port.x) && x <= Math.max(lane, route.port.x)) return true;
      }
      return false;
    };
    const mayShare = (route: Route, owners: Set<string>, key: string, direction: "h" | "v") => {
      if (!owners.size) return true;
      for (const ownerKey of owners) {
        const other = routeByKey.get(ownerKey);
        if (!other || !sharesPort(route, other, key, direction)) return false;
      }
      return true;
    };
    const free = (route: Route, points: Point[]) => {
      for (const [key, cell] of cellsOf(points)) {
        const taken = occupancy.get(key);
        if (!taken) continue;
        if (cell.h && !mayShare(route, taken.h, key, "h")) return false;
        if (cell.v && !mayShare(route, taken.v, key, "v")) return false;
      }
      return true;
    };
    const claim = (route: Route, points: Point[]) => {
      for (const [key, cell] of cellsOf(points)) {
        const taken = occupancy.get(key) ?? { h: new Set<string>(), v: new Set<string>() };
        if (cell.h) taken.h.add(route.key);
        if (cell.v) taken.v.add(route.key);
        occupancy.set(key, taken);
      }
    };

    // Rows a wire may run along: any row the map has, nearest the two ports first, and the
    // ones a column leaves empty when the wire has to cross that column.
    const columnSpans = new Map<number, Array<[number, number]>>();
    for (const node of nodes) {
      if (node.layer < 0) continue;
      columnSpans.set(node.layer, [...(columnSpans.get(node.layer) ?? []), [node.y, node.y + node.h]]);
    }
    // The runs every wire is going to draw along its ports, known before anything is drawn.
    // A wire that skips a column picks a row none of them uses, because it would otherwise
    // lay itself over a run that is drawn later and read as one line with it.
    const reserved: Array<{ key: string; y: number; from: number; to: number }> = [];
    for (const route of routes) {
      const first = route.blocker.layer;
      const last = route.node.layer - 1;
      const exitLane = laneX(first, laneOf.get(`${first}|${route.key}`) ?? 0);
      const entryLane = laneX(last, laneOf.get(`${last}|${route.key}`) ?? 0);
      reserved.push({ key: route.key, y: route.out.y, from: Math.min(route.out.x, exitLane), to: Math.max(route.out.x, exitLane) });
      reserved.push({ key: route.key, y: route.port.y, from: Math.min(entryLane, route.port.x), to: Math.max(entryLane, route.port.x) });
    }
    // A wire that finds no free row anywhere goes under the map, and the map grows a row to
    // hold it rather than share a cell.
    let grownTo = height;
    const rowsNear = (near: number, column?: number): number[] => {
      const spans = column === undefined ? [] : (columnSpans.get(column) ?? []);
      const rows: number[] = [];
      for (let y = 0; y < grownTo; y++) {
        if (!spans.some(([top, end]) => y >= top && y < end)) rows.push(y);
      }
      return rows.sort((a, b) => Math.abs(a - near) - Math.abs(b - near) || a - b);
    };

    /**
     * A wire whose straight run is taken bends through a spare column: out of the port,
     * into the spare, along the row, and into its lane at the target's row. Spare columns
     * sit on both sides of the lanes, so a bend never runs down a lane another wire uses.
     */
    const columnsFor = (gap: number) => [...leftBendXs(gap), ...rightBendXs(gap)];
    const rowDetour = (route: Route, lane: number, column: number, row: number): Point[] => [
      route.out,
      { x: column, y: route.out.y },
      { x: column, y: row },
      { x: lane, y: row },
      { x: lane, y: route.port.y },
      route.port,
    ];
    // Leave the port's row through a spare column on one side and enter the target's row
    // through a spare on the other: the two port rows may each be held by another wire,
    // and the detour crosses the gap on a row of its own between the columns.
    const around = (route: Route, exit: number, entry: number, row: number): Point[] => [
      route.out,
      { x: exit, y: route.out.y },
      { x: exit, y: row },
      { x: entry, y: row },
      { x: entry, y: route.port.y },
      route.port,
    ];
    const bend = (route: Route, gap: number, lane: number): Point[] | undefined => {
      const columns = columnsFor(gap);
      const rows = rowsNear((route.out.y + route.port.y) / 2);
      for (const column of columns) {
        const shifted = [route.out, { x: column, y: route.out.y }, { x: column, y: route.port.y }, route.port];
        if (free(route, shifted)) return shifted;
        for (const row of rows) {
          const points = rowDetour(route, lane, column, row);
          if (free(route, points)) return points;
        }
      }
      for (const exit of columns) {
        for (const entry of columns) {
          if (entry === exit) continue;
          for (const row of rows) {
            const points = around(route, exit, entry, row);
            if (free(route, points)) return points;
          }
        }
      }
      return undefined;
    };

    // Short wires first: they are the ones that read best straight, and a wire that skips
    // columns can afford to go round whatever they leave.
    const byLayer = (a: Route, b: Route) => a.blocker.layer - b.blocker.layer || a.port.y - b.port.y || a.out.y - b.out.y;
    const ordered = [
      ...routes.filter((route) => route.node.layer - route.blocker.layer === 1).sort(byLayer),
      ...routes.filter((route) => route.node.layer - route.blocker.layer > 1).sort(byLayer),
    ];

    for (const route of ordered) {
      const gap = route.blocker.layer;
      const span = route.node.layer - gap;
      const lane = laneX(gap, laneOf.get(`${gap}|${route.key}`) ?? 0);

      if (span === 1) {
        const direct = [route.out, { x: lane, y: route.out.y }, { x: lane, y: route.port.y }, route.port];
        let points = free(route, direct) ? direct : bend(route, gap, lane);
        if (points === undefined) {
          // No spare column of this gap can take the bend: widen the gap and route again.
          failedGaps.add(gap);
          points = direct;
        }
        claim(route, points);
        edges.push({ from: route.blocker.id, to: route.node.id, points });
        continue;
      }

      // A dependency that skips a column crosses it where the column leaves a row empty: the
      // wire turns at that row, runs past the boxes it has nothing to do with, and turns
      // into the lane of the next gap.
      const points: Point[] = [route.out];
      let y = route.out.y;
      let lastX = route.out.x;
      for (let i = 0; i < span - 1; i++) {
        const column = gap + 1 + i;
        const into = laneX(gap + i, laneOf.get(`${gap + i}|${route.key}`) ?? 0);
        const outOf = laneX(gap + i + 1, laneOf.get(`${gap + i + 1}|${route.key}`) ?? 0);
        let row: number | undefined;
        const from = Math.min(into, outOf);
        const to = Math.max(into, outOf);
        for (const candidate of rowsNear((y + route.port.y) / 2, column)) {
          // A run another wire is going to draw on this row would merge with this one.
          if (reserved.some((run) => run.key !== route.key && run.y === candidate && run.from <= to && run.to >= from)) continue;
          const attempt = [...points, { x: into, y }, { x: into, y: candidate }, { x: outOf, y: candidate }];
          if (free(route, attempt)) {
            row = candidate;
            points.length = 0;
            points.push(...attempt);
            break;
          }
        }
        if (row === undefined) {
          let grownRow = grownTo;
          let grownPoints: Point[] | undefined;
          while (grownRow < grownTo + 32) {
            const attempt = [...points, { x: into, y }, { x: into, y: grownRow }, { x: outOf, y: grownRow }];
            if (free(route, attempt)) {
              grownPoints = attempt;
              break;
            }
            grownRow++;
          }
          if (grownPoints) {
            grownTo = Math.max(grownTo, grownRow + 1);
            row = grownRow;
            points.length = 0;
            points.push(...grownPoints);
          } else {
            for (let g = gap; g < route.node.layer; g++) failedGaps.add(g);
            row = grownTo++;
            points.push({ x: into, y }, { x: into, y: row }, { x: outOf, y: row });
          }
        }
        y = row;
        lastX = outOf;
      }
      let full: Point[] = [...points, { x: lastX, y: route.port.y }, route.port];
      if (!free(route, full)) {
        // The final approach is part of the wire too: if another exit runs along the
        // target's row, the jump bends through a spare column of the last gap instead of
        // laying its tail on the same cells.
        const lastGap = route.node.layer - 1;
        const columns = columnsFor(lastGap);
        let alt: Point[] | undefined;
        for (const column of columns) {
          if (column === lastX) continue;
          const candidate = [...points, { x: column, y }, { x: column, y: route.port.y }, route.port];
          if (free(route, candidate)) {
            alt = candidate;
            break;
          }
        }
        if (alt) full = alt;
        else {
          warnings.push(`no clear approach for ${route.blocker.id} -> ${route.node.id}`);
          for (let g = gap; g < route.node.layer; g++) failedGaps.add(g);
        }
      }
      claim(route, full);
      edges.push({ from: route.blocker.id, to: route.node.id, jump: true, points: full });
    }

    return {
      layout: {
        nodes,
        byId,
        edges,
        layers: layers.map((ids) => ids.map((id) => byId.get(id)!)),
        width,
        height: Math.max(height, grownTo),
        warnings,
      },
      failed: [...failedGaps],
    };
  };

  const extra = Array.from({ length: Math.max(1, layers.length + 1) }, () => 0);
  let result = attempt(extra);
  for (let round = 0; result.failed.length && round < 12; round++) {
    for (const gap of result.failed) extra[gap] = (extra[gap] ?? 0) + 1;
    result = attempt(extra);
  }
  return result.layout;
}

/** Open, unblocked, unclaimed: the edge of the known. */
export function frontierOf(tickets: Ticket[]): Set<string> {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const frontier = new Set<string>();
  for (const ticket of tickets) {
    if (ticket.status !== "open" || ticket.assignee) continue;
    if (ticket.type === "map") continue;
    const blocked = ticket.blockedBy.some((id) => byId.get(id)?.status === "open");
    if (!blocked) frontier.add(ticket.id);
  }
  return frontier;
}
