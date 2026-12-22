/**
 * Native desktop layout for a wayfinder map, in world points.
 *
 * The columns are the same dependency layers the TUI draws (shared `measureColumns`),
 * but the geometry is designed for cards rather than terminal cells: fixed-width cards
 * whose height follows the wrapped title, one right-side port per unblocked ticket and
 * one left-side port per blocker, curved wires between adjacent columns and orthogonal
 * wires that travel through a free corridor past the columns in between.
 *
 * Pure data in, pure data out: no UI nodes, no host services, so every number here can
 * be checked headlessly.
 */

import { measureColumns } from "./layout.ts";
import { frontierOf, shortId, type MapGraph, type Ticket } from "./model.ts";
import { step, type Direction, type Target } from "./nav.ts";

export type TicketState = "ready" | "claimed" | "blocked" | "done" | "dropped" | "map";

export interface Point {
  x: number;
  y: number;
}

export type Rect = Target;

/** World-point constants at zoom 1. */
export const CARD_W = 240;
export const COL_GAP = 92;
export const ROW_GAP = 16;
export const PAD_X = 13;
export const PAD_Y = 11;
export const CARD_GAP = 4;
export const HEADER_H = 19;
export const TITLE_SIZE = 12;
export const TITLE_LINE_H = 17;
export const META_SIZE = 10;
export const CARD_MIN_H = 68;
/** Conservative average glyph width at TITLE_SIZE, used to wrap titles in layout. */
export const TITLE_CHARS = 28;
/** Map padding around the content bounds. */
export const BOUNDS_PAD = 24;

export interface MapNode {
  id: string;
  ticket: Ticket;
  state: TicketState;
  layer: number;
  order: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Wrapped title lines the card height was computed for. */
  lines: string[];
  /** Text used in the compact mark level. */
  label: string;
}

export interface MapEdge {
  key: string;
  from: string;
  to: string;
  fromLayer: number;
  toLayer: number;
  /** True when the wire crosses at least one whole intermediate column. */
  jump: boolean;
  /** Cubic control points for a curve, or the polyline vertices for a jump. */
  points: Point[];
  start: Point;
  end: Point;
  labelAt: Point;
}

export interface MapBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface MapLayout {
  nodes: MapNode[];
  byId: Map<string, MapNode>;
  edges: MapEdge[];
  layers: MapNode[][];
  bounds: MapBounds;
  frontier: Set<string>;
  warnings: string[];
  omittedDependencies: Array<{ from: string; to: string }>;
  counts: Record<TicketState, number>;
}

/** The glyph a ticket wears. Selection is not a state, so it never changes the glyph. */
export function glyphOf(state: TicketState): string {
  switch (state) {
    case "map":
      return "◆";
    case "done":
      return "✓";
    case "dropped":
      return "✗";
    case "claimed":
      return "◐";
    case "ready":
      return "●";
    default:
      return "○";
  }
}

export function stateOf(ticket: Ticket, frontier: ReadonlySet<string>): TicketState {
  if (ticket.type === "map") return "map";
  if (ticket.status === "closed") return ticket.outcome === "dropped" ? "dropped" : "done";
  if (ticket.assignee) return "claimed";
  if (frontier.has(ticket.id)) return "ready";
  return "blocked";
}

/** Greedy word wrap for the card layout. A word longer than the line is split. */
export function wrapTitle(text: string, maxChars = TITLE_CHARS): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines: string[] = [];
  let current = "";
  const flush = () => {
    if (current) lines.push(current);
    current = "";
  };
  for (const word of words) {
    if (word.length > maxChars) {
      flush();
      let rest = word;
      while (rest.length > maxChars) {
        lines.push(rest.slice(0, maxChars));
        rest = rest.slice(maxChars);
      }
      current = rest;
      continue;
    }
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  flush();
  return lines.length ? lines : [""];
}

export function cardHeight(lines: string[]): number {
  return Math.max(CARD_MIN_H, Math.round(PAD_Y * 2 + HEADER_H + CARD_GAP + lines.length * TITLE_LINE_H));
}

/** The compact label the mark level draws. */
export function markLabel(ticket: Ticket, state: TicketState): string {
  return `${glyphOf(state)} ${shortId(ticket.id)}`;
}

/** Splits a map's layout warnings from its source warnings without duplicates. */
export function collectWarnings(graph: MapGraph, layoutWarnings: readonly string[]): string[] {
  const seen = new Set<string>();
  const all: string[] = [];
  for (const warning of [...graph.warnings, ...layoutWarnings]) {
    const text = warning.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    all.push(text);
  }
  return all;
}

function cleanPoints(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - point.x) < 0.01 && Math.abs(last.y - point.y) < 0.01) continue;
    out.push(point);
  }
  return out;
}

/**
 * The corridor row for a wire that skips columns: the nearest horizontal line to the
 * mean of its two ports that crosses no card of any intermediate column, with a clear
 * margin above and below. When a dense column leaves no such row, the wire takes the
 * free channel just above the whole map.
 */
function corridorRow(
  candidates: readonly Point[],
  layers: ReadonlyArray<ReadonlyArray<{ y: number; h: number }>>,
  intermediate: readonly number[],
  topChannel: number,
): number {
  const blocked = (y: number) =>
    intermediate.some((layer) =>
      layers[layer]!.some((card) => y > card.y - 8 && y < card.y + card.h + 8),
    );
  const ys = candidates.map((point) => point.y);
  const middle = ys.reduce((sum, y) => sum + y, 0) / Math.max(1, ys.length);
  const options = new Set<number>();
  for (const y of ys) options.add(y);
  for (const layer of intermediate) {
    for (const card of layers[layer] ?? []) {
      options.add(card.y - 8 - ROW_GAP / 2);
      options.add(card.y + card.h + 8 + ROW_GAP / 2);
    }
  }
  const sorted = [...options].sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle) || a - b);
  for (const y of sorted) {
    if (!blocked(y)) return y;
  }
  return topChannel;
}

/**
 * Builds the GUI layout for a map graph. Card geometry is independent of the viewport:
 * the camera pans and zooms over these world points.
 */
export function layoutMap(graph: MapGraph): MapLayout {
  const tickets = graph.tickets;
  const frontier = frontierOf(tickets);
  const { layers: layerIds, warnings: rawWarnings } = measureColumns(tickets);
  // columnsOf already puts ticket warnings, unknown blockers and omitted cycles into
  // its warnings. The omitted dependency list is derived the same way the TUI does.
  const work = tickets.filter((ticket) => ticket.type !== "map");
  const workById = new Map(work.map((ticket) => [ticket.id, ticket]));
  const warnings = [...rawWarnings];

  const nodes: MapNode[] = [];
  const layers: MapNode[][] = [];
  const byId = new Map<string, MapNode>();

  layerIds.forEach((ids, layer) => {
    const cards: MapNode[] = [];
    ids.forEach((id, order) => {
      const ticket = workById.get(id);
      if (!ticket) return;
      const lines = wrapTitle(ticket.title);
      const h = cardHeight(lines);
      const state = stateOf(ticket, frontier);
      const node: MapNode = {
        id,
        ticket,
        state,
        layer,
        order,
        x: layer * (CARD_W + COL_GAP),
        y: 0,
        w: CARD_W,
        h,
        lines,
        label: markLabel(ticket, state),
      };
      cards.push(node);
      nodes.push(node);
      byId.set(id, node);
    });
    layers.push(cards);
  });

  // Columns start on the same top line, like the TUI layout: a short column stays next
  // to the blockers it hangs off instead of drifting down beside a tall neighbour.
  for (const cards of layers) {
    let cursor = 0;
    for (const card of cards) {
      card.y = cursor;
      cursor += card.h + ROW_GAP;
    }
  }

  const layerOf = new Map(nodes.map((node) => [node.id, node.layer]));
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const node of nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
  }
  const omittedDependencies: Array<{ from: string; to: string }> = [];
  const pending: Array<{ from: MapNode; to: MapNode }> = [];
  for (const node of nodes) {
    const ticket = node.ticket;
    for (const blockerId of ticket.blockedBy) {
      if (blockerId === node.id) continue;
      const blocker = byId.get(blockerId);
      if (!blocker) continue;
      const fromLayer = layerOf.get(blockerId)!;
      const toLayer = node.layer;
      if (fromLayer < toLayer) {
        outgoing.get(blockerId)!.push(node.id);
        incoming.get(node.id)!.push(blockerId);
        pending.push({ from: blocker, to: node });
      } else {
        omittedDependencies.push({ from: blockerId, to: node.id });
      }
    }
  }

  const portY = new Map<string, number>();
  const placePorts = (node: MapNode, others: string[]) => {
    const sorted = [...others].sort((a, b) => {
      const first = byId.get(a)!;
      const second = byId.get(b)!;
      return first.y + first.h / 2 - (second.y + second.h / 2) || first.order - second.order || a.localeCompare(b);
    });
    const count = sorted.length;
    if (!count) return;
    const top = node.y + 18;
    const bottom = node.y + node.h - 16;
    const middle = node.y + node.h / 2;
    const spacing = count > 1 ? Math.max(2.5, Math.min(16, (bottom - top) / (count - 1))) : 0;
    const span = spacing * (count - 1);
    const start = Math.max(top, Math.min(bottom - span, middle - span / 2));
    sorted.forEach((id, index) => {
      portY.set(`${node.id}|${id}`, Math.round((start + spacing * index) * 10) / 10);
    });
  };
  for (const node of nodes) {
    placePorts(node, outgoing.get(node.id)!);
    placePorts(node, incoming.get(node.id)!);
  }

  const topChannel = -BOUNDS_PAD - 10;
  const edges: MapEdge[] = [];
  for (const { from, to } of pending) {
    const fromY = portY.get(`${from.id}|${to.id}`) ?? from.y + from.h / 2;
    const toY = portY.get(`${to.id}|${from.id}`) ?? to.y + to.h / 2;
    const start: Point = { x: from.x + from.w, y: fromY };
    const end: Point = { x: to.x, y: toY };
    const span = to.layer - from.layer;
    const key = `${from.id}>${to.id}`;
    if (span === 1) {
      const dx = Math.max(28, (end.x - start.x) * 0.46);
      const points: Point[] = [
        start,
        { x: start.x + dx, y: start.y },
        { x: end.x - dx, y: end.y },
        end,
      ];
      const labelAt = { x: start.x + 8, y: start.y - 9 };
      edges.push({ key, from: from.id, to: to.id, fromLayer: from.layer, toLayer: to.layer, jump: false, points, start, end, labelAt });
      continue;
    }
    const ax = start.x + Math.round(COL_GAP * 0.34);
    const bx = end.x - Math.round(COL_GAP * 0.34);
    const intermediate: number[] = [];
    for (let layer = from.layer + 1; layer < to.layer; layer++) intermediate.push(layer);
    const corridor = corridorRow([start, end], layers, intermediate, topChannel);
    const points = cleanPoints([
      start,
      { x: ax, y: start.y },
      { x: ax, y: corridor },
      { x: bx, y: corridor },
      { x: bx, y: end.y },
      end,
    ]);
    const labelAt = { x: start.x + 8, y: start.y - 9 };
    edges.push({ key, from: from.id, to: to.id, fromLayer: from.layer, toLayer: to.layer, jump: true, points, start, end, labelAt });
  }

  // Bounds cover the cards and every routed wire, including a corridor above the map.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grow = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const node of nodes) {
    grow(node.x, node.y);
    grow(node.x + node.w, node.y + node.h);
  }
  for (const edge of edges) {
    for (const point of edge.points) grow(point.x, point.y);
  }
  if (!nodes.length) {
    minX = 0;
    minY = 0;
    maxX = CARD_W;
    maxY = CARD_MIN_H;
  }
  const bounds: MapBounds = {
    minX: minX - BOUNDS_PAD,
    minY: minY - BOUNDS_PAD,
    maxX: maxX + BOUNDS_PAD,
    maxY: maxY + BOUNDS_PAD,
    width: maxX - minX + BOUNDS_PAD * 2,
    height: maxY - minY + BOUNDS_PAD * 2,
  };

  const counts: Record<TicketState, number> = {
    ready: 0,
    claimed: 0,
    blocked: 0,
    done: 0,
    dropped: 0,
    map: 0,
  };
  for (const ticket of tickets) counts[stateOf(ticket, frontier)]++;

  return {
    nodes,
    byId,
    edges,
    layers,
    bounds,
    frontier,
    warnings,
    omittedDependencies,
    counts,
  };
}

/** SVG path data for one edge: a cubic curve for adjacent columns, rounded elbows otherwise. */
export function edgePath(edge: MapEdge, worldToView: (point: Point) => Point, corner = 10): string {
  const points = edge.points.map(worldToView);
  const round = (value: number) => Math.round(value * 100) / 100;
  const at = (point: Point) => `${round(point.x)} ${round(point.y)}`;
  if (!edge.jump) {
    return `M ${at(points[0]!)} C ${at(points[1]!)}, ${at(points[2]!)}, ${at(points[3]!)}`;
  }
  if (points.length < 2) return "";
  // Orthogonal path with rounded corners: stop short of each interior vertex, then
  // curve into the next segment through the vertex.
  let d = `M ${at(points[0]!)}`;
  for (let index = 1; index < points.length - 1; index++) {
    const previous = points[index - 1]!;
    const cornerPoint = points[index]!;
    const next = points[index + 1]!;
    const inLength = Math.hypot(cornerPoint.x - previous.x, cornerPoint.y - previous.y);
    const outLength = Math.hypot(next.x - cornerPoint.x, next.y - cornerPoint.y);
    const reach = Math.min(corner, inLength / 2, outLength / 2);
    if (reach < 0.5) {
      d += ` L ${at(cornerPoint)}`;
      continue;
    }
    const before = {
      x: cornerPoint.x - ((cornerPoint.x - previous.x) / Math.max(0.001, inLength)) * reach,
      y: cornerPoint.y - ((cornerPoint.y - previous.y) / Math.max(0.001, inLength)) * reach,
    };
    const after = {
      x: cornerPoint.x + ((next.x - cornerPoint.x) / Math.max(0.001, outLength)) * reach,
      y: cornerPoint.y + ((next.y - cornerPoint.y) / Math.max(0.001, outLength)) * reach,
    };
    d += ` L ${at(before)} Q ${at(cornerPoint)} ${at(after)}`;
  }
  d += ` L ${at(points[points.length - 1]!)}`;
  return d;
}

/** Arrowhead triangle at the target end of a wire, in view coordinates. */
export function arrowHead(edge: MapEdge, worldToView: (point: Point) => Point, size: number): number[][] {
  const end = worldToView(edge.end);
  const tip = { x: end.x, y: end.y };
  const back = tip.x - size * 1.9;
  const half = size * 0.85;
  return [
    [tip.x, tip.y],
    [back, tip.y - half],
    [back + size * 0.35, tip.y],
    [back, tip.y + half],
  ];
}

/** Hit test a view-space point against the map cards. Topmost (last drawn) wins. */
export function ticketAt(layout: MapLayout, world: Point): MapNode | undefined {
  for (let index = layout.nodes.length - 1; index >= 0; index--) {
    const node = layout.nodes[index]!;
    if (world.x >= node.x && world.x <= node.x + node.w && world.y >= node.y && world.y <= node.y + node.h) return node;
  }
  return undefined;
}

/** Arrow-key movement over the card geometry, using the shared navigation rules. */
export function stepTicket(layout: MapLayout, from: string | undefined, direction: Direction): string | undefined {
  if (!from) return undefined;
  return step(layout.nodes, from, direction);
}

/** Next ticket in the ready frontier after the current selection, wrapping around. */
export function nextFrontier(layout: MapLayout, selected: string | undefined, backwards = false): string | undefined {
  const ids = layout.nodes.filter((node) => node.state === "ready").map((node) => node.id);
  if (!ids.length) return undefined;
  const anchor = selected ? ids.indexOf(selected) : -1;
  const delta = backwards ? -1 : 1;
  const index = anchor < 0 ? (backwards ? ids.length - 1 : 0) : (anchor + delta + ids.length) % ids.length;
  return ids[index];
}

/** Default selection when a map opens: the first ready ticket, else the first open ticket. */
export function defaultSelection(layout: MapLayout): string | undefined {
  const ready = layout.nodes.find((node) => node.state === "ready");
  if (ready) return ready.id;
  const open = layout.nodes.find((node) => node.ticket.status === "open");
  if (open) return open.id;
  return layout.nodes[0]?.id;
}
