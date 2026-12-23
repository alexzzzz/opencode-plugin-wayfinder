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
import { frontierOf, shortId, type MapGraph, type Point, type Ticket } from "./model.ts";
import { step, type Direction, type Target } from "./nav.ts";
import { wrapText } from "./width.ts";

export type TicketState = "ready" | "claimed" | "blocked" | "done" | "dropped" | "map";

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
/** Vertical margins that keep wire ports inside a card's padding. */
export const PORT_TOP = 18;
export const PORT_BOTTOM = 16;
export const PORT_MIN_GAP = 8;
export const PORT_MAX_GAP = 16;
/** Edge label box and collision search constants, in world points. */
export const LABEL_H = 16;
export const LABEL_GAP = 2;
export const LABEL_CHAR_W = 6.2;
export const LABEL_PAD_X = 3;
export const LABEL_SEARCH_ROWS = 6;
/** Spacing between parallel jump-wire lanes and clearance from a card edge, in world points. */
export const WIRE_LANE_GAP = 5;
export const WIRE_LANE_MARGIN = 10;
/** How many parallel lane offsets one candidate row or column may try first. */
const MAX_WIRE_LANES = 18;
/** How far corridor search keeps doubling lane offsets before giving up. */
const MAX_CORRIDOR_LANES = 1024;
/** Tolerance for comparing wire coordinates, in world points. */
const EPSILON = 0.01;

export interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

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
}

/** One orthogonal run of a routed jump wire, in world points. */
export interface WireSegment {
  axis: "horizontal" | "vertical";
  from: Point;
  to: Point;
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
  /** Horizontal runs and vertical risers of a jump wire, in route order; empty for curves. */
  segments: WireSegment[];
  /** Placed top-left of the label box in world space. */
  labelAt: Point;
  /** True when a free label row was found; false when the label was dropped. */
  labelVisible: boolean;
  /** World-space label box used for collision checks and rendering, when visible. */
  labelRect?: BoxRect;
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

/** Greedy word wrap for the card layout, splitting long words between graphemes. */
export function wrapTitle(text: string, maxChars = TITLE_CHARS): string[] {
  const lines = wrapText(text, Math.max(1, maxChars));
  return lines.length ? lines : [""];
}

/** Height a card needs to keep every port inside its vertical padding. */
export function portHeight(count: number): number {
  return count > 1 ? PORT_TOP + PORT_BOTTOM + (count - 1) * PORT_MIN_GAP : 0;
}

export function cardHeight(lines: string[], ports = 0): number {
  const title = Math.round(PAD_Y * 2 + HEADER_H + CARD_GAP + lines.length * TITLE_LINE_H);
  return Math.max(CARD_MIN_H, title, portHeight(ports));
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
    if (last && Math.abs(last.x - point.x) < EPSILON && Math.abs(last.y - point.y) < EPSILON) continue;
    out.push(point);
  }
  return out;
}

/** The horizontal runs and vertical risers a cleaned orthogonal polyline traces. */
export function wireSegments(points: readonly Point[]): WireSegment[] {
  const segments: WireSegment[] = [];
  for (let index = 0; index + 1 < points.length; index++) {
    const from = points[index]!;
    const to = points[index + 1]!;
    const dx = Math.abs(to.x - from.x);
    const dy = Math.abs(to.y - from.y);
    if (dx < EPSILON && dy < EPSILON) continue;
    if (dy < EPSILON) segments.push({ axis: "horizontal", from, to });
    else if (dx < EPSILON) segments.push({ axis: "vertical", from, to });
  }
  return segments;
}

/** True when a recorded segment is aligned with the axis it claims. */
export function segmentAligned(segment: WireSegment): boolean {
  return segment.axis === "horizontal"
    ? Math.abs(segment.from.y - segment.to.y) <= EPSILON
    : Math.abs(segment.from.x - segment.to.x) <= EPSILON;
}

function overlaps(aMin: number, aMax: number, bMin: number, bMax: number): boolean {
  return Math.min(aMax, bMax) - Math.max(aMin, bMin) > EPSILON;
}

/** True when two same-axis wire segments share more than a single point. */
export function segmentsConflict(a: WireSegment, b: WireSegment): boolean {
  if (a.axis !== b.axis) return false;
  const horizontal = a.axis === "horizontal";
  const aLine = horizontal ? a.from.y : a.from.x;
  const bLine = horizontal ? b.from.y : b.from.x;
  if (Math.abs(aLine - bLine) > EPSILON) return false;
  const aMin = Math.min(horizontal ? a.from.x : a.from.y, horizontal ? a.to.x : a.to.y);
  const aMax = Math.max(horizontal ? a.from.x : a.from.y, horizontal ? a.to.x : a.to.y);
  const bMin = Math.min(horizontal ? b.from.x : b.from.y, horizontal ? b.to.x : b.to.y);
  const bMax = Math.max(horizontal ? b.from.x : b.from.y, horizontal ? b.to.x : b.to.y);
  return overlaps(aMin, aMax, bMin, bMax);
}

/** True when two jump wires share a horizontal run or a vertical riser. */
export function jumpWiresConflict(a: MapEdge, b: MapEdge): boolean {
  for (const first of a.segments) {
    for (const second of b.segments) {
      if (segmentsConflict(first, second)) return true;
    }
  }
  return false;
}

/** True when a jump wire's horizontal run crosses the interior of an intermediate card. */
export function jumpCorridorBlocked(
  layers: ReadonlyArray<ReadonlyArray<{ x: number; y: number; w: number; h: number }>>,
  edge: MapEdge,
): boolean {
  if (!edge.jump) return false;
  for (let layer = edge.fromLayer + 1; layer < edge.toLayer; layer++) {
    for (const card of layers[layer] ?? []) {
      for (const segment of edge.segments) {
        if (segment.axis !== "horizontal") continue;
        const minX = Math.min(segment.from.x, segment.to.x);
        const maxX = Math.max(segment.from.x, segment.to.x);
        if (maxX < card.x || minX > card.x + card.w) continue;
        if (segment.from.y > card.y && segment.from.y < card.y + card.h) return true;
      }
    }
  }
  return false;
}

function routeConflicts(route: readonly WireSegment[], occupied: readonly WireSegment[]): boolean {
  for (const segment of route) {
    for (const other of occupied) {
      if (segmentsConflict(segment, other)) return true;
    }
  }
  return false;
}

/** Parallel lane offsets nearest first: +gap, -gap, +2gap, -2gap, ... */
function* laneOffsets(maxLane: number): Generator<number> {
  for (let lane = 1; lane <= maxLane; lane++) {
    yield lane * WIRE_LANE_GAP;
    yield -lane * WIRE_LANE_GAP;
  }
}

interface RouteContext {
  readonly layers: ReadonlyArray<ReadonlyArray<{ y: number; h: number }>>;
  readonly occupied: readonly WireSegment[];
  readonly topChannel: number;
}

/**
 * Candidate corridor rows for a wire that skips columns: the card-free horizontal lines
 * nearest the mean of its two ports first, with parallel lane offsets added around each
 * so several jumps can share the same corridor area without drawing one trunk. A dense
 * column with no free row falls back to lanes around the channel above the map.
 */
function corridorRows(
  candidates: readonly Point[],
  intermediate: readonly number[],
  context: RouteContext,
  laneLimit: number,
): number[] {
  const blocked = (y: number) =>
    intermediate.some((layer) =>
      context.layers[layer]!.some((card) => y > card.y - 8 && y < card.y + card.h + 8),
    );
  const ys = candidates.map((point) => point.y);
  const middle = ys.reduce((sum, y) => sum + y, 0) / Math.max(1, ys.length);
  const options = new Set<number>();
  for (const y of ys) options.add(y);
  for (const layer of intermediate) {
    for (const card of context.layers[layer] ?? []) {
      options.add(card.y - 8 - ROW_GAP / 2);
      options.add(card.y + card.h + 8 + ROW_GAP / 2);
    }
  }
  const baseRows = [...options]
    .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle) || a - b)
    .filter((y) => !blocked(y));
  const bases = baseRows.length ? baseRows : [context.topChannel];
  const rows = new Set<number>();
  for (const base of bases) {
    if (!blocked(base)) rows.add(base);
    for (const offset of laneOffsets(laneLimit)) {
      const y = base + offset;
      if (!blocked(y)) rows.add(y);
    }
  }
  return [...rows].sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle) || a - b);
}

/**
 * Riser columns in one gap, nearest the preferred column first. The five-point lanes are
 * tried first; when a dense map occupies them all, every remaining column in the gap is
 * offered so a new riser is added instead of laying one over an earlier wire.
 */
function riserColumns(preferred: number, gapStart: number, gapEnd: number): number[] {
  const low = gapStart + WIRE_LANE_MARGIN;
  const high = gapEnd - WIRE_LANE_MARGIN;
  const columns: number[] = [];
  const seen = new Set<number>();
  const add = (x: number) => {
    if (x < low || x > high || seen.has(x)) return;
    seen.add(x);
    columns.push(x);
  };
  add(preferred);
  for (const offset of laneOffsets(MAX_WIRE_LANES)) add(preferred + offset);
  const reach = Math.max(preferred - low, high - preferred);
  for (let step = 1; step <= reach; step++) {
    add(preferred + step);
    add(preferred - step);
  }
  return columns;
}

interface JumpRoute {
  points: Point[];
  segments: WireSegment[];
}

/**
 * Routes one jump wire through a card-free corridor row and riser lanes that overlap no
 * earlier jump wire. Crossings stay allowed: only collinear runs are rejected.
 */
function routeJump(
  start: Point,
  end: Point,
  fromLayer: number,
  toLayer: number,
  context: RouteContext,
): JumpRoute {
  const intermediate: number[] = [];
  for (let layer = fromLayer + 1; layer < toLayer; layer++) intermediate.push(layer);
  const axChoices = riserColumns(start.x + Math.round(COL_GAP * 0.34), start.x, start.x + COL_GAP);
  const bxChoices = riserColumns(end.x - Math.round(COL_GAP * 0.34), end.x - COL_GAP, end.x);
  const build = (ax: number, bx: number, corridor: number): JumpRoute => {
    const points = cleanPoints([
      start,
      { x: ax, y: start.y },
      { x: ax, y: corridor },
      { x: bx, y: corridor },
      { x: bx, y: end.y },
      end,
    ]);
    return { points, segments: wireSegments(points) };
  };
  const viableRisers = (choices: readonly number[], polyline: (x: number) => Point[]) =>
    choices.filter((x) => !routeConflicts(wireSegments(cleanPoints(polyline(x))), context.occupied));

  let laneLimit = MAX_WIRE_LANES;
  for (;;) {
    const corridors = corridorRows([start, end], intermediate, context, laneLimit);
    for (const corridor of corridors) {
      const viableAx = viableRisers(axChoices, (ax) => [
        start,
        { x: ax, y: start.y },
        { x: ax, y: corridor },
      ]);
      if (!viableAx.length) continue;
      const viableBx = viableRisers(bxChoices, (bx) => [
        { x: bx, y: corridor },
        { x: bx, y: end.y },
        end,
      ]);
      if (!viableBx.length) continue;
      for (const ax of viableAx) {
        for (const bx of viableBx) {
          const route = build(ax, bx, corridor);
          if (!routeConflicts(route.segments, context.occupied)) return route;
        }
      }
    }
    if (laneLimit >= MAX_CORRIDOR_LANES) break;
    laneLimit = Math.min(MAX_CORRIDOR_LANES, laneLimit * 2);
  }
  return build(axChoices[0]!, bxChoices[0]!, corridorRows([start, end], intermediate, context, laneLimit)[0]!);
}

/**
 * Builds the GUI layout for a map graph. Card geometry is independent of the viewport:
 * the camera pans and zooms over these world points.
 */
export function layoutMap(graph: MapGraph): MapLayout {
  const tickets = graph.tickets;
  const frontier = frontierOf(tickets);
  const { layers: layerIds, warnings: rawWarnings, omittedDependencies } = measureColumns(tickets);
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
      };
      cards.push(node);
      nodes.push(node);
      byId.set(id, node);
    });
    layers.push(cards);
  });

  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const node of nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
  }
  const pending: Array<{ from: MapNode; to: MapNode }> = [];
  for (const node of nodes) {
    const ticket = node.ticket;
    for (const blockerId of ticket.blockedBy) {
      if (blockerId === node.id) continue;
      const blocker = byId.get(blockerId);
      if (!blocker) continue;
      if (blocker.layer < node.layer) {
        outgoing.get(blockerId)!.push(node.id);
        incoming.get(node.id)!.push(blockerId);
        pending.push({ from: blocker, to: node });
      }
    }
  }

  // Grow every card for the larger of its wrapped title and its port lists before
  // columns are placed, so a dense fan never pushes a port outside its card.
  for (const node of nodes) {
    const ports = Math.max(outgoing.get(node.id)!.length, incoming.get(node.id)!.length);
    node.h = cardHeight(node.lines, ports);
  }

  // Columns start on the same top line, like the TUI layout: a short column stays next
  // to the blockers it hangs off instead of drifting down beside a tall neighbour.
  for (const cards of layers) {
    let cursor = 0;
    for (const card of cards) {
      card.y = cursor;
      cursor += card.h + ROW_GAP;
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
    const top = node.y + PORT_TOP;
    const bottom = node.y + node.h - PORT_BOTTOM;
    const middle = node.y + node.h / 2;
    const spacing = count > 1 ? Math.max(PORT_MIN_GAP, Math.min(PORT_MAX_GAP, (bottom - top) / (count - 1))) : 0;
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
  const jumpSegments: WireSegment[] = [];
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
      edges.push({
        key,
        from: from.id,
        to: to.id,
        fromLayer: from.layer,
        toLayer: to.layer,
        jump: false,
        points,
        start,
        end,
        segments: [],
        labelAt,
        labelVisible: false,
      });
      continue;
    }
    const route = routeJump(start, end, from.layer, to.layer, { layers, occupied: jumpSegments, topChannel });
    jumpSegments.push(...route.segments);
    const labelAt = { x: start.x + 8, y: start.y - 9 };
    edges.push({
      key,
      from: from.id,
      to: to.id,
      fromLayer: from.layer,
      toLayer: to.layer,
      jump: true,
      points: route.points,
      start,
      end,
      segments: route.segments,
      labelAt,
      labelVisible: false,
    });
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

  // Place every edge label once, deterministically and independent of selection or hover,
  // so hot labels keep their positions between renders. A label moves to the nearest free
  // vertical row or is dropped rather than drawn over another label.
  const labelLow = bounds.minY + 2;
  const labelHigh = bounds.maxY - LABEL_H - 2;
  const placedLabels: BoxRect[] = [];
  const labelsOverlap = (a: BoxRect, b: BoxRect) =>
    a.x < b.x + b.w + LABEL_GAP &&
    a.x + a.w + LABEL_GAP > b.x &&
    a.y < b.y + b.h + LABEL_GAP &&
    a.y + a.h + LABEL_GAP > b.y;
  for (const edge of edges) {
    const width = Math.ceil(shortId(edge.to).length * LABEL_CHAR_W + LABEL_PAD_X * 2);
    const x = edge.labelAt.x;
    const desiredY = edge.labelAt.y;
    let chosen: BoxRect | undefined;
    for (let row = 0; row <= LABEL_SEARCH_ROWS && !chosen; row++) {
      const offsets = row === 0 ? [0] : [row, -row];
      for (const offset of offsets) {
        const y = desiredY + offset * (LABEL_H + LABEL_GAP);
        if (y < labelLow || y > labelHigh) continue;
        const candidate: BoxRect = { x, y, w: width, h: LABEL_H };
        if (placedLabels.some((other) => labelsOverlap(candidate, other))) continue;
        chosen = candidate;
        break;
      }
    }
    if (chosen) {
      edge.labelAt = { x: chosen.x, y: chosen.y };
      edge.labelRect = chosen;
      edge.labelVisible = true;
      placedLabels.push(chosen);
    } else {
      edge.labelVisible = false;
      edge.labelRect = undefined;
    }
  }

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
