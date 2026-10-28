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

export type TicketType = "research" | "prototype" | "grilling" | "task";

export interface Ticket {
  id: string;
  title: string;
  type: TicketType;
  status: "open" | "closed";
  assignee?: string;
  blockedBy: string[];
  /** Set by the GitHub source; absent for local markdown. */
  url?: string;
  warnings?: string[];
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
  points: Point[];
}

export interface LayoutOptions {
  nodeW: number;
  nodeH: number;
  rowGap: number;
  colGap: number;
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

export const DETAIL_LAYOUT: LayoutOptions = { nodeW: 16, nodeH: 3, rowGap: 1, colGap: 6 };
export const OVERVIEW_LAYOUT: LayoutOptions = { nodeW: 1, nodeH: 1, rowGap: 1, colGap: 10 };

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
    for (const blocker of tickets.get(id)!.blockedBy) {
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
    preds.set(ticket.id, ticket.blockedBy.filter((b) => tickets.has(b)));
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

export function layoutGraph(tickets: Ticket[], options: LayoutOptions = DETAIL_LAYOUT): Layout {
  const warnings: string[] = [];
  const byIdTickets = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  for (const ticket of tickets) {
    for (const warning of ticket.warnings ?? []) warnings.push(`${ticket.id}: ${warning}`);
  }

  const layerOf = assignLayers(byIdTickets, warnings);
  const layerCount = Math.max(0, ...layerOf.values());
  const layers = orderLayers(byIdTickets, layerOf, layerCount);

  const nodes: LayoutNode[] = [];
  let x = 0;
  for (let depth = 0; depth < layers.length; depth++) {
    layers[depth].forEach((id, order) => {
      const y = order * (options.nodeH + options.rowGap);
      nodes.push({
        id,
        layer: depth,
        order,
        x,
        y,
        w: options.nodeW,
        h: options.nodeH,
        inPort: { x: x - 1, y: y + Math.floor(options.nodeH / 2) },
        outPort: { x: x + options.nodeW, y: y + Math.floor(options.nodeH / 2) },
      });
    });
    x += options.nodeW + options.colGap;
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: LayoutEdge[] = [];

  // One lane per edge inside each inter-layer gap, so parallel edges stay apart.
  // Edges are assigned in target-row order, which keeps lanes from crossing each
  // other inside the gap.
  const lanes = new Map<number, Array<{ blocker: LayoutNode; node: LayoutNode }>>();
  for (const node of nodes) {
    for (const blockerId of byIdTickets.get(node.id)!.blockedBy) {
      const blocker = byId.get(blockerId);
      if (!blocker) continue;
      const list = lanes.get(blocker.layer) ?? [];
      list.push({ blocker, node });
      lanes.set(blocker.layer, list);
    }
  }

  const laneCount = Math.max(1, options.colGap - 3);
  for (const [gap, list] of lanes) {
    list.sort((a, b) => a.node.inPort.y - b.node.inPort.y || a.blocker.inPort.y - b.blocker.inPort.y);
    list.forEach(({ blocker, node }, index) => {
      const channelX = blocker.x + options.nodeW + 1 + (index % laneCount);
      edges.push({
        from: blocker.id,
        to: node.id,
        points: [
          blocker.outPort,
          { x: channelX, y: blocker.outPort.y },
          { x: channelX, y: node.inPort.y },
          node.inPort,
        ],
      });
    });
  }

  const width = nodes.length ? Math.max(...nodes.map((n) => n.x + n.w)) : 0;
  const height = nodes.length ? Math.max(...nodes.map((n) => n.y + n.h)) : 0;

  return { nodes, byId, edges, layers: layers.map((ids) => ids.map((id) => byId.get(id)!)), width, height, warnings };
}

/** Open, unblocked, unclaimed: the edge of the known. */
export function frontierOf(tickets: Ticket[]): Set<string> {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const frontier = new Set<string>();
  for (const ticket of tickets) {
    if (ticket.status !== "open" || ticket.assignee) continue;
    const blocked = ticket.blockedBy.some((id) => byId.get(id)?.status === "open");
    if (!blocked) frontier.add(ticket.id);
  }
  return frontier;
}
