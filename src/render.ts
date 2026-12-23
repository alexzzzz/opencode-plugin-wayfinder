/**
 * ASCII/box-drawing renderer over a plain cell grid.
 *
 * One map, fitted to a panel the host sizes (roughly 60-100 columns by
 * 20-35 rows). The zoom picks how much of each ticket shows:
 *
 * - below 1x, the mark level: one mark and the ticket's number per ticket,
 *   edges merged into the grid, every ticket kept on screen;
 * - at 1x and closer, the box level: each ticket is a box with its type on the
 *   top border and its name wrapped in the body, edges routed between boxes.
 *
 * Nothing here touches @opentui: it produces lines of text, so the layout can be
 * checked in a terminal before it is wired into the TUI.
 *
 * The cell grid lives in `grid.ts` and the legend card in `legend.ts`; this module
 * sizes, lays out and paints the map.
 */

import {
  GLYPH_LAYOUT,
  frontierOf,
  layoutGraph,
  measureColumns,
  shortId,
  type Layout,
  type LayoutEdge,
  type LayoutNode,
  type Ticket,
} from "./layout.ts";
import { clip, Frame, wrap, type Role, type Segment } from "./grid.ts";
import { drawLegend, legendPlan, type LegendEntry, type Rect } from "./legend.ts";
import { DEFAULT_ZOOM, formatZoom, isDefaultZoom, spaced } from "./zoom.ts";
import { pinAt, type Pin, type Target } from "./cursor.ts";
import { clusterWidth, displayWidth } from "./width.ts";

/**
 * The mark a ticket wears. An open ticket says where it stands in the flow, a closed
 * one says how it ended: a tick for work that landed, a cross for work that was
 * dropped. The map is its own glyph. Selection is not a state, so it gets no mark of
 * its own: the mark always shows where the ticket stands.
 */
function statusGlyph(ticket: Ticket, frontier: Set<string>): string {
  if (ticket.type === "map") return "◆";
  if (ticket.status === "closed") return ticket.outcome === "dropped" ? "✗" : "✓";
  if (ticket.assignee) return "◐";
  if (frontier.has(ticket.id)) return "●";
  return "○";
}

/** The title on the left and the view state on the right; nothing else. */
function header(frame: Frame, title: string, right: string) {
  const rightWidth = displayWidth(right);
  frame.text(frame.width - rightWidth - 1, 0, right, rightWidth, "chrome");
  frame.text(1, 0, clip(title, Math.max(0, frame.width - rightWidth - 3)), frame.width - rightWidth - 3, "text");
}

function footer(frame: Frame, keys: string) {
  frame.text(1, frame.height - 1, clip(keys, frame.width - 2), frame.width - 2, "chrome");
}

/** Rows the map keeps for itself, whatever the card wants. */
const MIN_MAP_ROWS = 6;
/** Rows the map may use: the panel minus the header, the clear row under it, the warning
 *  row and the footer. The map stops above the warning row, so the bottom border of a
 *  box is never erased by chrome. */
export function mapArea(height: number): number {
  return Math.max(MIN_MAP_ROWS, height - 4);
}

/**
 * The colour an edge takes: the selected ticket's own blockers and dependents burn in
 * the selection's colour, everything else steps back. Bundled lines are ambiguous by
 * nature, and a reader resolves them by following the bright ones.
 */
function edgeRole(edge: LayoutEdge, selected: string): Role {
  return edge.from === selected || edge.to === selected ? "focus" : "edge";
}

/** What a wire ends on: a box opens its border, a glyph has a free cell beside it. */
type PortKind = "box" | "glyph";

/** A cell an arrowhead belongs in, painted once every wire is on the frame. */
interface Arrow {
  x: number;
  y: number;
  role: Role;
  /** Mark-level arrows sit in the target's port cell and may end a vertical stroke too. */
  kind: PortKind;
}

/** A reference written on a wire: the id at the exit, or the id at the entry of a jump. */
interface Label {
  x: number;
  y: number;
  text: string;
  role: Role;
}

function drawEdge(
  frame: Frame,
  edge: LayoutEdge,
  dx: number,
  dy: number,
  role: Role,
  kind: PortKind,
  arrows: Arrow[],
  labels: Label[],
) {
  const port = edge.points[edge.points.length - 1]!;

  for (let i = 0; i < edge.points.length - 1; i++) {
    const a = edge.points[i];
    const b = edge.points[i + 1];
    if (a.y === b.y) frame.hRun(a.x + dx, b.x + dx, a.y + dy, role);
    else frame.vRun(a.y + dy, b.y + dy, a.x + dx, role);
  }

  // The exit says what the wire leads to: `#397▸` right after the box that unblocks it.
  // Following a wire through a column of crossings is work; reading the number off its
  // exit is not.
  if (kind === "box") {
    const text = `${shortId(edge.to)}▸`;
    const out = edge.points[0]!;
    // The out port is the border cell itself: the reference starts in the first cell of
    // the gap, so the frame keeps its junction glyph.
    labels.push({ x: out.x + dx + 1, y: out.y + dy, text, role });
  }
  // The arrow says which way the dependency runs: the line ends at the ticket that is
  // blocked, and the arrowhead sits in the cell next to it, so the wire touches the mark
  // it leads to instead of stopping one cell short. Its cell is claimed last, because a
  // wire drawn later would otherwise paint a plain `─` over it.
  const arrowX = port.x + dx - (kind === "box" ? 1 : 0);
  arrows.push({ x: arrowX, y: port.y + dy, role, kind });
}

export interface ViewOptions {
  width: number;
  height: number;
  title: string;
  selected: string;
  /** Mouse pan in cells, added to the automatic centring. */
  panX?: number;
  panY?: number;
  /** Spacing scale; the graph is drawn at natural size at 1. */
  zoom?: number;
  /** Message from a failed refresh, shown on the warning row while the last map stays. */
  error?: string;
  /** Source warnings from outside the layout, shown beside the layout's own warnings. */
  warnings?: readonly string[];
}

/**
 * The one place a view is spelled out. Every option arrives with its default applied, so
 * two views for the same picture are equal field by field, and a new option joins the
 * comparison below by being added here and nowhere else.
 */
export function viewOptions(options: ViewOptions) {
  return {
    width: options.width,
    height: options.height,
    title: options.title,
    selected: options.selected,
    panX: options.panX ?? 0,
    panY: options.panY ?? 0,
    zoom: options.zoom ?? DEFAULT_ZOOM,
    error: options.error ?? "",
    warnings: options.warnings ?? [],
  };
}

/** A view with every option resolved: what a painting carries and the panel compares. */
export type ResolvedView = ReturnType<typeof viewOptions>;

/** The fields a view is made of, read from the builder so no list has to be kept by hand. */
const VIEW_FIELDS = Object.keys(viewOptions({ width: 0, height: 0, title: "", selected: "" })) as (keyof ResolvedView)[];

/** Field equality for views: warning lists compare by their entries, the rest by value. */
function sameField(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }
  return left === right;
}

/** Header label for the zoom, shown only when it is not the default. */
function zoomLabel(zoom: number): string {
  return isDefaultZoom(zoom) ? "" : formatZoom(zoom);
}

/**
 * Whether two views paint the same frame: equality over every field `viewOptions` produces.
 * This compares the views alone; the panel's staleness test also asks whether the painting
 * drew the same tickets, and both halves live in `canReuse`.
 */
export function sameView(one: ViewOptions, other: ViewOptions): boolean {
  const left = viewOptions(one);
  const right = viewOptions(other);
  return VIEW_FIELDS.every((field) => sameField(left[field], right[field]));
}

/**
 * Which sides of the map run past the panel. A map larger than the window is not
 * squeezed to fit — it pans — so the header has to say that the rest is there. The
 * markers sit with the zoom label, where they can never cover a ticket.
 */
function cutLabel(layout: Layout, dx: number, dy: number, options: ViewOptions, area: number): string {
  const top = 2;
  const bottom = top + area - 1;
  let marks = "";
  if (dy < top) marks += "▲";
  if (dy + layout.height - 1 > bottom) marks += "▼";
  if (dx < 0) marks += "◄";
  if (dx + layout.width > options.width) marks += "►";
  return marks;
}

/**
 * Where the graph sits when nothing is panned: centred when it fits, otherwise
 * centred on the selected ticket. Panning is added on top and clamped so a few
 * columns of the graph always stay on screen.
 */
function viewOffsets(layout: Layout, id: string, options: ViewOptions, top: number) {
  const usable = Math.max(1, options.height - top - 1);
  const node = layout.byId.get(id);

  const fitsX = layout.width <= options.width - 2;
  const fitsY = layout.height <= usable;

  const centredX = Math.floor((options.width - layout.width) / 2);
  // Centre vertically in the rows the header and the chrome leave: the map covers the
  // panel it is given, and a graph with room to spare sits in the middle of it.
  const spare = Math.max(0, usable - layout.height);
  const centredY = top + Math.floor(spare / 2);

  const baseDx = fitsX ? centredX : node
    ? -Math.min(Math.max(node.x + Math.floor(node.w / 2) - Math.floor(options.width / 2), 0), Math.max(0, layout.width - options.width + 2))
    : 0;
  const baseDy = fitsY ? centredY : node
    ? top - Math.min(Math.max(node.y - Math.floor(usable / 2), 0), Math.max(0, layout.height - usable))
    : top;

  const panX = options.panX ?? 0;
  const panY = options.panY ?? 0;
  const minDx = 3 - layout.width;
  const maxDx = options.width - 3;
  const minDy = top - layout.height + 2;
  const maxDy = options.height - 3;

  return {
    dx: Math.round(Math.min(Math.max(baseDx + panX, minDx), maxDx)),
    dy: Math.round(Math.min(Math.max(baseDy + panY, minDy), maxDy)),
  };
}

/**
 * From this zoom a ticket is drawn as a box with its name instead of one glyph:
 * the map keeps a single mode, and the wheel decides how much of a ticket shows.
 */
const BOX_ZOOM = 1;

/**
 * The mark layout at a zoom: the ticket is its mark and its number, and the columns go to
 * the gaps, so no ticket is ever dropped. Each gap takes one lane per wire that crosses
 * it, exactly as in a box map, or two wires land in one cell and the junction reads as a
 * single line.
 */
function glyphLayout(tickets: Ticket[], zoom: number): Layout {
  const label = Math.max(1, ...tickets.map((ticket) => 1 + 1 + shortId(ticket.id).length));
  return layoutGraph(tickets, {
    ...GLYPH_LAYOUT,
    nodeW: label,
    bordered: false,
    rowGap: spaced(GLYPH_LAYOUT.rowGap, zoom, 1),
    minColGap: spaced(GLYPH_LAYOUT.minColGap, zoom, 4),
  });
}

/**
 * The box layout for a panel. Every box has the same width and no name changes it; a
 * long name makes its own box taller instead of wider, and no name is ever cut. A map
 * wider or taller than the panel is not squeezed to fit: it pans, and the header points
 * at the sides where it runs past the panel.
 */
function boxLayout(tickets: Ticket[], zoom: number, height: number): Layout {
  // The narrowest box worth drawing has three floors: the top border of the widest box,
  // two lines of an average name, and a readable minimum. A map whose boxes hold a
  // typical name in three lines is a map of columns of text, not of tickets. Each zoom
  // step then adds columns, which is the only thing the wheel changes once names are
  // never cut.
  const border = Math.max(0, ...tickets.map((ticket) => 1 + 1 + shortId(ticket.id).length + 2 + ticket.type.length));
  const mean = tickets.length
    ? Math.round(tickets.reduce((sum, ticket) => sum + displayWidth(ticket.title), 0) / tickets.length)
    : 0;
  const base = Math.max(16, border + 4, Math.ceil(mean / 2) + 4);
  const nodeW = base + Math.round(Math.max(0, zoom - 1) * 6);

  // A box needs a row per edge that meets it, so two blockers never share one arrow.
  const known = new Set(tickets.map((ticket) => ticket.id));
  const blockers = new Map<string, number>();
  const dependents = new Map<string, number>();
  for (const ticket of tickets) {
    for (const id of ticket.blockedBy) {
      if (!known.has(id) || id === ticket.id) continue;
      blockers.set(ticket.id, (blockers.get(ticket.id) ?? 0) + 1);
      dependents.set(id, (dependents.get(id) ?? 0) + 1);
    }
  }

  const inner = nodeW - 4;
  const heights = new Map(
    tickets.map((ticket) => {
      // A name is never cut: it takes the rows it needs and the box grows for them.
      const lines = wrap(ticket.title, inner).length;
      const ports = Math.max(blockers.get(ticket.id) ?? 0, dependents.get(ticket.id) ?? 0);
      const body = Math.max(1, lines, ports) + (ticket.assignee ? 1 : 0);
      return [ticket.id, 2 + body] as const;
    }),
  );
  const heightOf = (id: string) => heights.get(id) ?? 3;

  // Rows: the stack of boxes in the tallest column sets the height, and the gaps take
  // up a little of what the panel has left, so a short graph is not crammed against
  // the header. Columns are counted here, not by building a layout and reading it back.
  const stacks = measureColumns(tickets).layers.map((layer) => ({
    stack: layer.reduce((sum, id) => sum + heightOf(id), 0),
    count: layer.length,
  }));
  const natural = (gap: number) =>
    Math.max(0, ...stacks.map(({ stack, count }) => stack + gap * Math.max(0, count - 1)));
  let rowGap = 1;
  while (rowGap < 3 && natural(rowGap + 1) <= Math.max(0, height)) rowGap++;

  return layoutGraph(tickets, { nodeW, nodeH: 3, rowGap, heightOf, minColGap: Math.max(4, Math.round(3 * zoom)) });
}

/** How many graph layouts the renderer has actually built; cached views reuse one. */
let layoutCalls = 0;
/** How many times the map layer was painted; panoffsets reuse it. */
let mapPaints = 0;

/** Number of times the renderer ran the graph layout, read by the drag-cost check. */
export function layoutCallCount(): number {
  return layoutCalls;
}

/** Number of full map-layer paints, read by the drag and compensation reuse checks. */
export function mapPaintCount(): number {
  return mapPaints;
}

/**
 * Drops the cached scene and map layer and resets the paint counters. The panel calls
 * this when its controller closes so a closed session's ticket list is not kept alive.
 */
export function clearRenderCache(): void {
  cachedScene = undefined;
  layoutCalls = 0;
  mapPaints = 0;
}

/** One laid-out scene: the geometry plus the resolved zoom and map area it was built for. */
interface Scene {
  readonly zoom: number;
  readonly boxed: boolean;
  readonly layout: Layout;
  readonly area: number;
  /** Map layers painted for this scene, keyed by selection; bounded small. */
  readonly layers: Map<string, MapLayer>;
}

/**
 * The last laid-out scene, keyed by ticket list identity, zoom and panel height. Those are
 * the only inputs to the layout: pan, selection, warnings and error move or decorate the
 * picture without changing where a ticket or wire sits, so a drag only repaints the frame
 * around the cached geometry.
 */
let cachedScene:
  | { readonly tickets: Ticket[]; readonly zoom: number; readonly height: number; readonly scene: Scene }
  | undefined;

function laidOut(tickets: Ticket[], options: ViewOptions): Scene {
  const zoom = options.zoom ?? DEFAULT_ZOOM;
  if (
    cachedScene &&
    cachedScene.tickets === tickets &&
    cachedScene.zoom === zoom &&
    cachedScene.height === options.height
  ) {
    return cachedScene.scene;
  }
  const boxed = zoom >= BOX_ZOOM;
  const area = mapArea(options.height);
  const layout = boxed ? boxLayout(tickets, zoom, area) : glyphLayout(tickets, zoom);
  layoutCalls++;
  const built: Scene = { zoom, boxed, layout, area, layers: new Map() };
  cachedScene = { tickets, zoom, height: options.height, scene: built };
  return built;
}

/**
 * A painted map in layout coordinates, before the panel crops and offsets it. It depends on
 * the laid-out scene and the selection (which colours blocks and edges), not on pan,
 * title, width or chrome, so a drag offsets this layer instead of painting the map again.
 */
interface MapLayer {
  readonly cells: string[][];
  readonly roles: Role[][];
}

/** How many selections' map layers one scene keeps before evicting the oldest. */
const MAX_PAINTED_LAYERS = 3;

function layerFor(tickets: Ticket[], view: ResolvedView, base: Scene): MapLayer {
  const existing = base.layers.get(view.selected);
  if (existing) {
    // Refresh the LRU position so a target painting's selection stays reusable.
    base.layers.delete(view.selected);
    base.layers.set(view.selected, existing);
    return existing;
  }
  const layout = base.layout;
  const width = Math.max(1, layout.width);
  const height = Math.max(1, layout.height);
  const canvas = new Frame(width, height);
  const frontier = frontierOf(tickets);
  const byId = new Map(tickets.map((t) => [t.id, t]));

  // Every dependency is drawn, at every zoom: the arrows are the map, and a reader who
  // zooms out to see the whole graph still has to see who blocks whom.
  const arrows: Arrow[] = [];
  const refs: Label[] = [];
  for (const edge of layout.edges) {
    drawEdge(canvas, edge, 0, 0, edgeRole(edge, view.selected), base.boxed ? "box" : "glyph", arrows, refs);
  }
  // A reference owns its cells: a later wire crossing them must not scribble over the
  // number, so every label goes on after the wires and before the arrowheads.
  for (const ref of refs) {
    canvas.runs(ref.x, ref.y, [[ref.text, ref.role]], displayWidth(ref.text));
  }
  for (const arrow of arrows) {
    const cell = canvas.cells[arrow.y]?.[arrow.x];
    // A mark-level wire ends in the target's port cell whether it arrived from the left or
    // descended into it. Only a plain stroke turns into the arrowhead: a junction glyph
    // belongs to a crossing wire and box arrows keep their place beside the border.
    if (cell === "─" || (arrow.kind === "glyph" && cell === "│")) {
      canvas.put(arrow.x, arrow.y, "▸", arrow.role);
    }
  }

  for (const node of layout.nodes) {
    const entry = byId.get(node.id);
    if (!entry) continue;
    const selected = node.id === view.selected;
    if (base.boxed) drawBox(canvas, entry, node, frontier, selected);
    else drawGlyph(canvas, entry, node, frontier, selected);
  }
  mapPaints++;
  const layer: MapLayer = { cells: canvas.cells, roles: canvas.roles };
  base.layers.set(view.selected, layer);
  while (base.layers.size > MAX_PAINTED_LAYERS) {
    const oldest = base.layers.keys().next().value;
    if (oldest === undefined) break;
    base.layers.delete(oldest);
  }
  return layer;
}

function blitLayer(frame: Frame, layer: MapLayer, dx: number, dy: number, top: number, bottom: number) {
  const lastRow = Math.min(frame.height, bottom);
  for (let y = Math.max(0, top); y < lastRow; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= layer.cells.length) continue;
    const sourceRow = layer.cells[sy]!;
    const sourceRoles = layer.roles[sy]!;
    const targetRow = frame.cells[y]!;
    const targetRoles = frame.roles[y]!;
    for (let x = 0; x < frame.width; x++) {
      const sx = x - dx;
      if (sx < 0 || sx >= sourceRow.length) continue;
      const ch = sourceRow[sx]!;
      const role = sourceRoles[sx]!;
      if (ch === "") {
        const head = x > 0 ? targetRow[x - 1] : undefined;
        if (head !== undefined && head !== "" && clusterWidth(head) === 2) {
          targetRow[x] = "";
          targetRoles[x] = role;
        }
        continue;
      }
      if (clusterWidth(ch) === 2) {
        if (x + 1 >= frame.width || sx + 1 >= sourceRow.length || sourceRow[sx + 1] !== "") continue;
        targetRow[x] = ch;
        targetRoles[x] = role;
        if (targetRow[x + 1] === undefined || targetRow[x + 1] !== "") {
          targetRow[x + 1] = " ";
          targetRoles[x + 1] = "chrome";
        }
        continue;
      }
      targetRow[x] = ch;
      targetRoles[x] = role;
    }
  }
}

/**
 * The colour a ticket's frame takes. Only the states that ask for something are loud:
 * ready, claimed and blocked. A closed ticket keeps a quiet frame whatever its
 * outcome, and the mark alone says how it ended. The selection wins over all of them
 * and the map root takes the accent.
 */
function frameRole(ticket: Ticket, frontier: Set<string>, selected: boolean): Role {
  if (selected) return "selected";
  if (ticket.status === "closed" && ticket.type !== "map") return "settled";
  return markRole(ticket, frontier);
}

/** The colour of the mark: where the ticket stands, whatever is selected. A closed
 *  ticket keeps its outcome coloured while its frame goes quiet. */
function markRole(ticket: Ticket, frontier: Set<string>): Role {
  if (ticket.type === "map") return "map";
  if (ticket.status === "closed") return ticket.outcome === "dropped" ? "dropped" : "done";
  if (ticket.assignee) return "claimed";
  return frontier.has(ticket.id) ? "ready" : "blocked";
}

/** Far out: the ticket's mark and its number on one row. A ticket with several ports is
 *  tall enough for one wire per row, so the same label is painted on every port row: a
 *  wire or arrowhead that lands beside a blank cell would look disconnected from its
 *  ticket. The mark keeps its state colour and the number takes the accent when the ticket
 *  is selected, so selection is visible without inventing a state. */
function drawGlyph(frame: Frame, entry: Ticket, node: LayoutNode, frontier: Set<string>, selected: boolean) {
  const parts: Segment[] = [
    [`${statusGlyph(entry, frontier)} `, markRole(entry, frontier)],
    [shortId(entry.id), selected ? "selected" : "chrome"],
  ];
  for (let y = node.y; y < node.y + node.h; y++) frame.runs(node.x, y, parts, node.w);
}

/**
 * Close in: the top border says the state, the id and the type, the body carries the
 * name over as many lines as it needs, and the frame and the mark keep the state. A
 * closed ticket goes quiet — frame and name both — and only its mark keeps a colour, so
 * finished work stops pulling the eye. The id sits first because a reader looks up a
 * ticket by number far more often than by name.
 */
function drawBox(frame: Frame, entry: Ticket, node: LayoutNode, frontier: Set<string>, selected: boolean) {
  const state = frameRole(entry, frontier, selected);
  frame.rect(node.x, node.y, node.w, node.h, selected, state);

  const inner = node.w - 4;
  frame.runs(
    node.x + 2,
    node.y,
    [
      [`${statusGlyph(entry, frontier)} `, markRole(entry, frontier)],
      [`${shortId(entry.id)}: `, "chrome"],
      [entry.type, "chrome"],
    ],
    inner,
  );

  // The name is the body: a title reads whole here, and a box grows a row for it
  // instead of the title being cut at the border. The claim line keeps its own row, so
  // the name never eats it.
  const body = node.h - 2;
  const quiet: Role = entry.status === "closed" ? "chrome" : "text";
  const nameLines = Math.max(1, body - (entry.assignee ? 1 : 0));
  const lines = wrap(entry.title, inner).slice(0, nameLines);
  lines.forEach((line, index) => frame.runs(node.x + 2, node.y + 1 + index, [[line, quiet]], inner));
  if (entry.assignee && lines.length < body) {
    frame.runs(node.x + 2, node.y + 1 + lines.length, [[`@${entry.assignee}`, "claimed"]], inner);
  }
}

/**
 * The frame, its text, and the geometry it was drawn from.
 *
 * The painting is the scene: a caller that wants the picture, the rectangles a pointer
 * resolves against, or the layout the wires were routed in reads one call, so pixels and
 * geometry cannot come from two different layout passes.
 */
export interface Painting {
  rows: string[];
  /** The cell grid, one entry per terminal column: a wide glyph sits in its first
   *  cell and the next cell is the empty continuation it reserves. */
  cells: string[][];
  roles: Role[][];
  /** Cells the legend card covers: the map is not visible there, so a check that reads
   *  the map has to skip this rectangle. */
  legend?: Rect & { entries: LegendEntry[] };
  /** One panel rectangle per ticket, in panel coordinates. */
  hits: Target[];
  /** Ids of the tickets that received a clipped hit rectangle, in layout order. */
  painted: string[];
  /** Ids of the painted tickets cut off by the map's top or bottom limit. */
  clipped: string[];
  /** The map in layout coordinates: the boxes, the wires, and any warning. */
  layout: Layout;
  /** Cell offset from layout coordinates to panel coordinates: a caller working in the
   *  layout's cells adds this deliberately. */
  dx: number;
  dy: number;
  /** Rows the map owns between the header and the warning row. */
  area: number;
  /** The view this painting was built for, every option resolved. */
  options: ResolvedView;
}

/**
 * Whether a panel cell lies inside the legend card. The card is chrome painted over the
 * map, so a cell under it names no ticket and takes no wheel anchor.
 */
export function inLegend(painting: Painting, x: number, y: number): boolean {
  const card = painting.legend;
  return card !== undefined && x >= card.x && x < card.x + card.width && y >= card.y && y < card.y + card.height;
}

/**
 * Whether a panel cell is inside the rows the map paints. The header row, the clear
 * row under it, the warning row, the footer and the clipped overflow past the map limit
 * are chrome: no ticket rectangle or wheel pin lives there.
 */
export function inMap(painting: Painting, x: number, y: number): boolean {
  return x >= 0 && x < painting.options.width && y >= 2 && y < 2 + painting.area;
}

/**
 * Whether a panel cell is chrome: the legend card, the header and clear row, the warning
 * row, the footer, or any cell outside the panel. Chrome takes no map click, pan or wheel.
 */
export function onChrome(painting: Painting, x: number, y: number): boolean {
  return inLegend(painting, x, y) || !inMap(painting, x, y);
}

/**
 * The ticket pin under a panel cell, or none. A pointer on the legend card or outside
 * the painted map rows is on chrome, not on a hidden ticket, so it resolves to no target.
 */
export function pinInPainting(painting: Painting, x: number, y: number): Pin | undefined {
  if (inLegend(painting, x, y)) return undefined;
  if (!inMap(painting, x, y)) return undefined;
  return pinAt(painting.hits, x, y);
}

/**
 * The ticket a cell of a painting names, or none. Only a cell inside a ticket's rectangle
 * counts: a click beside a box must not select the nearest one, so the caller clears the
 * selection instead. Both the panel and the check read this one answer.
 */
export function ticketAt(painting: Painting, x: number, y: number): string | undefined {
  const pin = pinInPainting(painting, x, y);
  return pin?.fx === undefined ? undefined : pin.id;
}

/** A painting and the tickets it drew: what the panel keeps between frames. */
export interface CachedPainting {
  readonly painting: Painting;
  readonly tickets: readonly Ticket[];
}

/**
 * Whether a cached painting may answer for the current view. A match needs both halves:
 * the painting must have been built for this view, and it must have drawn these tickets.
 * A refresh swaps the tickets without touching the view, and the old picture would name
 * blocks that no longer exist, so identity of the list is part of the question.
 */
export function canReuse(
  cached: CachedPainting | undefined,
  tickets: readonly Ticket[],
  view: ViewOptions,
): boolean {
  if (!cached) return false;
  return cached.tickets === tickets && sameView(cached.painting.options, view);
}

/**
 * The paintings a panel keeps between frames: the one on screen and the one prepared for
 * a view the panel is about to show. Selection compensation computes the target painting
 * before it knows the compensated pan, and the next frame for that same view reuses it
 * rather than painting the target twice.
 */
export interface PaintingCache {
  /** The painting last handed to the screen. */
  displayed?: CachedPainting;
  /** A painting prepared for a view that has not been displayed yet. */
  prepared?: CachedPainting;
}

/** The painting for a view, reusing the displayed or prepared one when it still applies. */
export function paintingFor(cache: PaintingCache, tickets: Ticket[], view: ViewOptions): Painting {
  const displayed = cache.displayed;
  if (displayed && canReuse(displayed, tickets, view)) return displayed.painting;
  const prepared = cache.prepared;
  if (prepared && canReuse(prepared, tickets, view)) return prepared.painting;
  const painting = paintMap(tickets, view);
  cache.prepared = { painting, tickets };
  return painting;
}

export function paintMap(tickets: Ticket[], options: ViewOptions): Painting {
  const view = viewOptions(options);
  const base = laidOut(tickets, view);
  const { dx, dy } = viewOffsets(base.layout, view.selected, { ...view, height: base.area + 3 }, 2);
  const frame = new Frame(view.width, view.height);
  const mapBottom = 2 + base.area;
  const layer = layerFor(tickets, view, base);
  blitLayer(frame, layer, dx, dy, 2, mapBottom);

  const hits: Target[] = [];
  const painted: string[] = [];
  const clipped: string[] = [];
  for (const node of base.layout.nodes) {
    // Clip each hit rectangle to the painted map rows: the header, clear row, warning
    // and footer are chrome, and rows past the map limit were never painted.
    const top = Math.max(node.y + dy, 2);
    const bottom = Math.min(node.y + dy + node.h, mapBottom);
    if (bottom <= top) continue;
    painted.push(node.id);
    if (node.y + dy < 2 || node.y + dy + node.h > mapBottom) clipped.push(node.id);
    hits.push({
      id: node.id,
      x: node.x + dx,
      y: top,
      w: node.w,
      h: bottom - top,
    });
  }

  // The map owns the rows above the legend card; nothing the map draws may reach into
  // them, so a ticket that runs past the area is cut by the panel edge like a wide map
  // is cut by its side, and the wheel or a drag brings it back.
  frame.blankRow(view.height - 2);
  frame.blankRow(view.height - 1);
  const cut = cutLabel(base.layout, dx, dy, view, base.area);
  const right = [cut, zoomLabel(view.zoom)].filter(Boolean).join(" ");
  header(frame, view.title, right);
  footer(frame, "wheel zoom  drag pans  enter open  q close");
  const legend = legendPlan(view.height);
  const card = drawLegend(frame, legend);
  // The warning row carries every problem the view knows about: a failed refresh first,
  // then source warnings passed by the caller, then the layout's own warnings. Each keeps
  // its place before the clip, so the row shows as many as fit and never paints over the
  // legend card's cells.
  const warnings = [view.error, ...view.warnings, ...base.layout.warnings].filter((warning) => warning.length > 0);
  if (warnings.length) {
    const room = Math.max(0, card ? card.x - 2 : view.width - 2);
    frame.text(1, view.height - 2, clip(`! ${warnings.join(" · ")}`, room), room, "warning");
  }
  return {
    rows: frame.rows(),
    cells: frame.cells,
    roles: frame.roles,
    legend: card,
    hits,
    painted,
    clipped,
    layout: base.layout,
    dx,
    dy,
    area: base.area,
    options: view,
  };
}

export function renderMap(tickets: Ticket[], options: ViewOptions): string {
  return paintMap(tickets, options).rows.join("\n");
}
