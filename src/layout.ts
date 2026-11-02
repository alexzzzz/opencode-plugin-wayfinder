/**
 * Layered layout for a wayfinder graph.
 *
 * Layers run left to right by dependency depth (a ticket sits one layer right of
 * its deepest blocker). Rows inside a layer are ordered by the barycenter of the
 * neighbours that connect to them, so edges between adjacent layers stay short.
 *
 * Pure data in, pure data out: no terminal, no renderer. The renderer decides how
 * much of the result fits.
 */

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
  /** The map issue this ticket is a sub-issue of; the map node has no parent. */
  parent?: string;
  /** Set by the GitHub source; absent for local markdown. */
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
   * A jump crosses a column. In a box map it is drawn as a label at the entry
   * instead of a wire: a line that skips a column has to travel through the empty
   * space of that column, and the detour reads as a bracket enclosing boxes it has
   * nothing to do with.
   */
  jump?: boolean;
  points: Point[];
}

export interface LayoutOptions {
  nodeW: number;
  nodeH: number;
  rowGap: number;
  colGap: number;
  /** Rows one box needs, when it differs from `nodeH`; the rows below it move down. */
  heightOf?: (id: string) => number;
  /**
   * A bordered node is a frame with ports on its border. A node without a border — a
   * mark or a label — is text, so its ports sit in the free cells on either side of it.
   * Defaults to `nodeW > 1`.
   */
  bordered?: boolean;
  /**
   * Columns reserved right after a bordered box's exit for the outgoing reference it
   * writes there (`#397▸`), before the lanes start. Zero leaves the gap to the wires.
   */
  lead?: number;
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
export const GLYPH_LAYOUT: LayoutOptions = { nodeW: 1, nodeH: 1, rowGap: 1, colGap: 10 };

/** Longest-path layering, tolerant of cycles and of blockers that are not in the set. */
function assignLayers(tickets: Map<string, Ticket>, warnings: string[]): Map<string, number> {
  const layer = new Map<string, number>();
  const state = new Map<string, 1 | 2>();

  const visit = (id: string, path: string[]): number => {
    const seen = state.get(id);
    if (seen === 2) return layer.get(id)!;
    if (seen === 1) {
      warnings.push(`cycle: ${[...path, id].join(" -> ")}`);
      return 0;
    }
    state.set(id, 1);
    let depth = 0;
    for (const blocker of upstreamOf(tickets.get(id)!)) {
      if (!tickets.has(blocker)) {
        warnings.push(`unknown blocker "${blocker}" on ${id}`);
        continue;
      }
      depth = Math.max(depth, visit(blocker, [...path, id]) + 1);
    }
    state.set(id, 2);
    layer.set(id, depth);
    return depth;
  };

  for (const id of tickets.keys()) visit(id, []);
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

export function layoutGraph(tickets: Ticket[], options: LayoutOptions): Layout {
  const warnings: string[] = [];
  const byIdTickets = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  for (const ticket of tickets) {
    for (const warning of ticket.warnings ?? []) warnings.push(`${ticket.id}: ${warning}`);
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

  const nodes: LayoutNode[] = [];
  let x = 0;
  // A box opens its border to a connector, so the edge lands on the frame cell and
  // the junction reads ├ or ┤; a mark or a label has no border, so the line stops in the
  // free cell beside it and the arrowhead goes in that cell.
  const bordered = options.bordered ?? options.nodeW > 1;
  const inset = bordered ? 0 : 1;
  const heightOf = (id: string) => Math.max(1, Math.round(options.heightOf?.(id) ?? options.nodeH));

  // The banner sits in the first row, and the columns start under it.
  let layerTop = 0;
  banner.forEach((ticket, order) => {
    const h = heightOf(ticket.id);
    const middle = Math.floor(h / 2);
    nodes.push({
      id: ticket.id,
      layer: -1,
      order,
      x: order * (options.nodeW + options.colGap),
      y: 0,
      w: options.nodeW,
      h,
      inPort: { x: order * (options.nodeW + options.colGap) - inset, y: middle },
      outPort: { x: order * (options.nodeW + options.colGap) + options.nodeW - 1 + inset, y: middle },
    });
    layerTop = Math.max(layerTop, h + options.rowGap);
  });

  for (let depth = 0; depth < layers.length; depth++) {
    let cursor = layerTop;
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
    x += options.nodeW + options.colGap;
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: LayoutEdge[] = [];
  const width = nodes.length ? Math.max(...nodes.map((n) => n.x + n.w)) : 0;
  const height = nodes.length ? Math.max(...nodes.map((n) => n.y + n.h)) : 0;

  // One lane per edge inside each inter-layer gap, so parallel edges stay apart.
  // Edges are assigned in target-row order, which keeps lanes from crossing each
  // other inside the gap.
  const lanes = new Map<number, Array<{ blocker: LayoutNode; node: LayoutNode }>>();
  for (const node of nodes) {
    if (node.layer < 0) continue;
    const ticket = workById.get(node.id)!;
    for (const blockerId of upstreamOf(ticket)) {
      const blocker = byId.get(blockerId);
      if (!blocker || blocker.layer < 0) continue;
      const list = lanes.get(blocker.layer) ?? [];
      list.push({ blocker, node });
      lanes.set(blocker.layer, list);
    }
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
  for (const list of lanes.values()) {
    for (const { blocker, node } of list) {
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

  const laneCount = Math.max(1, options.colGap - 3 - (options.lead ?? 0));

  for (const [gap, list] of lanes) {
    list.sort((a, b) => a.node.inPort.y - b.node.inPort.y || a.blocker.inPort.y - b.blocker.inPort.y);
    list.forEach(({ blocker, node }, index) => {
      const channelX = blocker.x + options.nodeW + 1 + (options.lead ?? 0) + (index % laneCount);
      const out = exitOf(blocker, node);
      const exit = { x: channelX, y: out.y };
      const port = portOf(node, blocker);
      // A box that skips a column is a label at its entry, not a wire: the detour a wire
      // would need runs through a column it does not belong to. A one-cell glyph has
      // nothing to route around, so there the long line is drawn and cheap.
      if (bordered && node.layer > blocker.layer + 1) {
        edges.push({ from: blocker.id, to: node.id, jump: true, points: [out, port] });
        return;
      }
      edges.push({
        from: blocker.id,
        to: node.id,
        points: [out, exit, { x: channelX, y: port.y }, port],
      });
    });
  }

  return { nodes, byId, edges, layers: layers.map((ids) => ids.map((id) => byId.get(id)!)), width, height, warnings };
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
