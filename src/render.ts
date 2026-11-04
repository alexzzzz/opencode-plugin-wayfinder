/**
 * ASCII/box-drawing renderer over a plain cell grid.
 *
 * Two views, both fitted to a panel the host sizes (roughly 60-100 columns by
 * 20-35 rows):
 *
 * - overview: the whole graph, one glyph per ticket, edges merged into the grid;
 * - detail: the selected ticket's own neighbourhood as boxes, which is what a
 *   narrow panel can actually show at readable size.
 *
 * Nothing here touches @opentui: it produces lines of text, so the layout can be
 * checked in a terminal before it is wired into the TUI.
 */

import {
  GLYPH_LAYOUT,
  frontierOf,
  layoutGraph,
  type Layout,
  type LayoutEdge,
  type LayoutNode,
  type Ticket,
} from "./layout.ts";
import { DEFAULT_ZOOM, formatZoom, isDefaultZoom, spaced } from "./zoom.ts";
import { pinAt, type Target } from "./cursor.ts";

const N = 1;
const E = 2;
const S = 4;
const W = 8;

const BITS: Record<string, number> = {
  "│": N | S,
  "─": E | W,
  "┌": E | S,
  "┐": S | W,
  "└": N | E,
  "┘": N | W,
  "├": N | S | E,
  "┤": N | S | W,
  "┬": E | S | W,
  "┴": N | E | W,
  "┼": N | E | S | W,
};

const GLYPH: Record<number, string> = {
  0: " ",
  [N]: "│",
  [E]: "─",
  [N | E]: "└",
  [S]: "│",
  [N | S]: "│",
  [S | E]: "┌",
  [N | S | E]: "├",
  [W]: "─",
  [N | W]: "┘",
  [E | W]: "─",
  [N | E | W]: "┴",
  [S | W]: "┐",
  [N | S | W]: "┤",
  [S | E | W]: "┬",
  [N | E | S | W]: "┼",
};

/**
 * What a cell means. The renderer decides the role of every glyph it places, and
 * the TUI turns the role into a colour, so the map's meaning never depends on where
 * a character happens to sit.
 */
export const ROLES = [
  "chrome",
  "text",
  "edge",
  "warning",
  "ready",
  "claimed",
  "blocked",
  "settled",
  "done",
  "dropped",
  "focus",
  "map",
  "selected",
] as const;

export type Role = (typeof ROLES)[number];

/** A run of text that shares one role. */
export type Segment = readonly [text: string, role: Role];

function measure(parts: readonly Segment[]): number {
  return parts.reduce((sum, [text]) => sum + text.length, 0);
}

export class Frame {
  readonly cells: string[][];
  /** What each cell means; the text view ignores it, the TUI paints from it. */
  readonly roles: Role[][];
  /** Direction bits per cell, kept apart from the glyph so a single-direction end
   *  is not mistaken for a two-direction interior cell when it is merged again. */
  private readonly masks: number[][];
  /** Rows at or past this one are not painted: the map stops above the legend card. */
  limit = Number.POSITIVE_INFINITY;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.cells = Array.from({ length: height }, () => Array.from({ length: width }, () => " "));
    this.roles = Array.from({ length: height }, () => Array.from({ length: width }, () => "chrome" as Role));
    this.masks = Array.from({ length: height }, () => Array.from({ length: width }, () => 0));
  }

  put(x: number, y: number, ch: string, role: Role = "chrome") {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || y >= this.limit) return;
    this.cells[y][x] = ch;
    this.roles[y][x] = role;
    this.masks[y][x] = BITS[ch] ?? 0;
  }

  /** Adds direction bits to a cell; the glyph follows the merged mask. */
  add(x: number, y: number, bits: number, role: Role = "chrome") {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || y >= this.limit) return;
    const next = this.masks[y][x]! | bits;
    this.masks[y][x] = next;
    this.cells[y][x] = GLYPH[next] ?? this.cells[y][x];
    this.roles[y][x] = role;
  }

  /** Draws a line glyph, merging with whatever line was already in the cell. */
  line(x: number, y: number, ch: string, role: Role = "chrome") {
    const bits = BITS[ch];
    if (bits === undefined) {
      this.put(x, y, ch, role);
      return;
    }
    this.add(x, y, bits, role);
  }

  /** Horizontal run; the end cells get one direction, the middle cells both. */
  hRun(x1: number, x2: number, y: number, role: Role = "chrome") {
    const from = Math.min(x1, x2);
    const to = Math.max(x1, x2);
    for (let x = from; x <= to; x++) {
      this.add(x, y, (x > from ? W : 0) | (x < to ? E : 0), role);
    }
  }

  vRun(y1: number, y2: number, x: number, role: Role = "chrome") {
    const from = Math.min(y1, y2);
    const to = Math.max(y1, y2);
    for (let y = from; y <= to; y++) {
      this.add(x, y, (y > from ? N : 0) | (y < to ? S : 0), role);
    }
  }

  hLine(x1: number, x2: number, y: number, role: Role = "chrome") {
    this.hRun(x1, x2, y, role);
  }

  vLine(y1: number, y2: number, x: number, role: Role = "chrome") {
    this.vRun(y1, y2, x, role);
  }

  text(x: number, y: number, value: string, max = this.width - x, role: Role = "chrome") {
    let column = x;
    for (const ch of value) {
      if (column >= x + max || column >= this.width) return;
      if (column >= 0) this.put(column, y, ch, role);
      column += 1;
    }
  }

  /**
   * Writes runs left to right from x, each in its own role, and returns the column
   * after the last one. A run that does not fit is clipped and stops the row.
   */
  runs(x: number, y: number, parts: readonly Segment[], max = this.width - x): number {
    let column = x;
    const end = x + max;
    for (const [value, role] of parts) {
      if (column >= end) break;
      const room = end - column;
      const text = value.length > room ? clip(value, room) : value;
      for (const ch of text) {
        if (column >= 0) this.put(column, y, ch, role);
        column += 1;
      }
      if (text.length < value.length) break;
    }
    return column;
  }

  rect(x: number, y: number, w: number, h: number, selected = false, role: Role = "chrome") {
    if (w < 2 || h < 2) return;
    for (let row = y + 1; row < y + h - 1; row++) {
      for (let column = x + 1; column < x + w - 1; column++) this.put(column, row, " ");
    }
    // Borders are drawn as line runs so a connector that already reached the edge
    // turns the frame into ├ or ┤ instead of stopping beside it.
    this.hRun(x, x + w - 1, y, role);
    this.hRun(x, x + w - 1, y + h - 1, role);
    this.vRun(y, y + h - 1, x, role);
    this.vRun(y, y + h - 1, x + w - 1, role);
    if (!selected) return;
    const DOUBLE: Record<string, string> = {
      "─": "═",
      "│": "║",
      "┌": "╔",
      "┐": "╗",
      "└": "╚",
      "┘": "╝",
      // The vertical stays double and the edge stays single: ╞ ╡ would thin the
      // frame to a single line exactly at the junction and break the box in two.
      "├": "╟",
      "┤": "╢",
      "┬": "╤",
      "┴": "╧",
      "┼": "╪",
      "╭": "╔",
      "╮": "╗",
      "╰": "╚",
      "╯": "╝",
    };
    const remap = (column: number, row: number) => {
      const glyph = this.cells[row]?.[column];
      const doubled = glyph ? DOUBLE[glyph] : undefined;
      if (doubled) this.put(column, row, doubled, role);
    };
    for (let i = 0; i < w; i++) {
      remap(x + i, y);
      remap(x + i, y + h - 1);
    }
    for (let i = 0; i < h; i++) {
      remap(x, y + i);
      remap(x + w - 1, y + i);
    }
  }

  /** Blanks a row so chrome drawn later is not pierced by scrolled content. */
  blankRow(y: number) {
    if (y < 0 || y >= this.height) return;
    for (let x = 0; x < this.width; x++) this.put(x, y, ' ');
  }

  /** Copies another frame in at an offset, clipping at the edges. */
  blit(source: Frame, dx: number, dy: number) {
    for (let y = 0; y < source.height; y++) {
      for (let x = 0; x < source.width; x++) {
        const ch = source.cells[y]?.[x];
        const role = source.roles[y]?.[x];
        if (ch !== undefined) this.put(dx + x, dy + y, ch, role);
      }
    }
  }

  /** The frame as lines of text, trailing blanks trimmed. */
  rows(): string[] {
    return this.cells.map((row) => row.join("").replace(/\s+$/, ""));
  }
}

export function clip(value: string, width: number): string {
  if (width <= 0) return "";
  if (value.length <= width) return value;
  if (width === 1) return "…";
  return `${value.slice(0, width - 1)}…`;
}

/**
 * Splits a title into lines no wider than `width`, breaking on spaces and, when a
 * single word is longer than a line, where the word overflows. Nothing is dropped: a
 * name is the one thing a box must never lose, so the box grows instead.
 */
export function wrap(value: string, width: number): string[] {
  if (width <= 0) return [];
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    if (!line) return;
    lines.push(line);
    line = "";
  };
  for (const word of value.split(/\s+/)) {
    if (!word) continue;
    if (line && line.length + 1 + word.length > width) flush();
    if (word.length > width) {
      for (let start = 0; start < word.length; start += width) {
        flush();
        line = word.slice(start, start + width);
      }
      continue;
    }
    line = line ? `${line} ${word}` : word;
  }
  flush();
  return lines;
}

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
  frame.text(frame.width - right.length - 1, 0, right, right.length, "chrome");
  frame.text(1, 0, clip(title, Math.max(0, frame.width - right.length - 3)), frame.width - right.length - 3, "text");
}

function footer(frame: Frame, keys: string) {
  frame.text(1, frame.height - 1, clip(keys, frame.width - 2), frame.width - 2, "chrome");
}

/**
 * The key for the marks: a card in the bottom-right corner, one entry per row, drawn
 * last so it sits on top of the chrome rather than pushing it around. The map stops
 * above it, so a ticket is never covered by the key.
 *
 * The statuses are the map's own language and stay longest; `map` and `selected` are the
 * extras, and a short panel drops them before it drops a status, and drops the card
 * entirely when even the statuses would leave too little room for the map.
 */
interface LegendEntry {
  /** The mark, in the colour the map paints that state. */
  mark: string;
  /** The word, in the colour the map paints a block in that state. */
  word: string;
  role: Role;
  /** The colour of the block's frame, which is what the word wears. */
  wordRole: Role;
}

interface Legend {
  entries: LegendEntry[];
  /** Card width, frame included. */
  width: number;
  /** Card height, frame included. */
  height: number;
}

/** Rows the map keeps for itself, whatever the card wants. */
const MIN_MAP_ROWS = 6;

function legendPlan(height: number): Legend {
  // A closed block is quiet on the map — a faint frame, a muted name — and only its mark
  // keeps the colour that says how it ended, so both the tick and the cross take a quiet
  // word here. The mark is what tells them apart, exactly as on the map.
  const status: LegendEntry[] = [
    { mark: "●", word: "ready", role: "ready", wordRole: "ready" },
    { mark: "◐", word: "claimed", role: "claimed", wordRole: "claimed" },
    { mark: "○", word: "blocked", role: "blocked", wordRole: "blocked" },
    { mark: "✓", word: "done", role: "done", wordRole: "settled" },
    { mark: "✗", word: "dropped", role: "dropped", wordRole: "settled" },
  ];
  const selected: LegendEntry = { mark: " ", word: "selected", role: "selected", wordRole: "selected" };
  const map: LegendEntry = { mark: "◆", word: "map", role: "map", wordRole: "map" };

  // A card spends two rows on its frame and needs a clear row above it, and it should
  // leave most of a short panel to the map.
  const fits = (rows: number) => rows + 2 <= height - 6;
  const options = [[selected, ...status, map], [selected, ...status], status];
  const entries = options.find((entry) => fits(entry.length)) ?? [];
  if (!entries.length) return { entries: [], width: 0, height: 0 };
  return {
    entries,
    width: Math.max(...entries.map(({ mark, word }) => mark.length + 1 + word.length)) + 4,
    height: entries.length + 2,
  };
}

/** A rectangle of cells, as the legend card or a ticket occupies it. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function drawLegend(frame: Frame, legend: Legend): (Rect & { entries: LegendEntry[] }) | undefined {
  if (!legend.entries.length) return undefined;
  const width = legend.width;
  const left = frame.width - width - 1;
  if (left < 1) return undefined;
  const bottom = frame.height - 2;
  const top = bottom - legend.height + 1;

  for (let y = top; y <= bottom; y++) {
    for (let x = left; x < frame.width; x++) frame.put(x, y, " ");
  }
  frame.runs(left, top, [[`┌${"─".repeat(width - 2)}┐`, "settled"]]);
  frame.runs(left, bottom, [[`└${"─".repeat(width - 2)}┘`, "settled"]]);
  for (let y = top + 1; y < bottom; y++) {
    frame.put(left, y, "│", "settled");
    frame.put(left + width - 1, y, "│", "settled");
  }
  legend.entries.forEach(({ mark, word, role, wordRole }, index) => {
    frame.runs(left + 2, top + 1 + index, [[`${mark} `, role], [word, wordRole]], width - 4);
  });
  return { x: left, y: top, width: frame.width - left, height: legend.height, entries: legend.entries };
}

/** Rows the map may use: the panel minus the header, the warning row and the footer. */
export function mapArea(height: number): number {
  return Math.max(MIN_MAP_ROWS, height - 3);
}

/** A ticket's id as the map writes it: the tracker prefix is noise on a box border. */
export function shortId(id: string): string {
  return id.replace(/^gh:/, "#");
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
    if (a.y === b.y) frame.hLine(a.x + dx, b.x + dx, a.y + dy, role);
    else frame.vLine(a.y + dy, b.y + dy, a.x + dx, role);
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
  arrows.push({ x: arrowX, y: port.y + dy, role });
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
  };
}

/** A view with every option resolved: what a painting carries and the panel compares. */
export type ResolvedView = ReturnType<typeof viewOptions>;

/** The fields a view is made of, read from the builder so no list has to be kept by hand. */
const VIEW_FIELDS = Object.keys(viewOptions({ width: 0, height: 0, title: "", selected: "" })) as (keyof ResolvedView)[];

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
  return VIEW_FIELDS.every((field) => left[field] === right[field]);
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
 * the gaps, so no ticket is ever dropped. The gap also has to hold one lane per edge that
 * crosses it, exactly as in a box map, or two wires land in one cell and the junction
 * reads as a single line.
 */
function glyphLayout(tickets: Ticket[], zoom: number): Layout {
  const lanes = lanesOf(layoutGraph(tickets, GLYPH_LAYOUT));
  const label = Math.max(1, ...tickets.map((ticket) => 1 + 1 + shortId(ticket.id).length));
  return layoutGraph(tickets, {
    ...GLYPH_LAYOUT,
    nodeW: label,
    bordered: false,
    rowGap: spaced(GLYPH_LAYOUT.rowGap, zoom, 1),
    colGap: Math.max(spaced(GLYPH_LAYOUT.colGap, zoom, 4), lanes + 3),
  });
}

/**
 * How many wires cross one gap at most: the lanes a single gap has to hold. A wire that
 * skips a column counts in every gap it passes, because it has a lane in each of them.
 */
function lanesOf(skeleton: Layout): number {
  const perGap = new Map<number, number>();
  for (const edge of skeleton.edges) {
    const from = skeleton.byId.get(edge.from);
    const to = skeleton.byId.get(edge.to);
    if (!from || !to) continue;
    for (let gap = from.layer; gap < to.layer; gap++) perGap.set(gap, (perGap.get(gap) ?? 0) + 1);
  }
  return Math.max(0, ...perGap.values());
}

/**
 * The box layout for a panel. Every box has the same width and no name changes it; a
 * long name makes its own box taller instead of wider, and no name is ever cut. A map
 * wider or taller than the panel is not squeezed to fit: it pans, and the header points
 * at the sides where it runs past the panel.
 */
function boxLayout(tickets: Ticket[], zoom: number, width: number, height: number): Layout {
  const skeleton = layoutGraph(tickets, GLYPH_LAYOUT);
  const columns = Math.max(1, skeleton.layers.length);

  // The narrowest box worth drawing has three floors: the top border of the widest box,
  // two lines of an average name, and a readable minimum. A map whose boxes hold a
  // typical name in three lines is a map of columns of text, not of tickets. Each zoom
  // step then adds columns, which is the only thing the wheel changes once names are
  // never cut.
  const border = Math.max(0, ...tickets.map((ticket) => 1 + 1 + shortId(ticket.id).length + 2 + ticket.type.length));
  const mean = tickets.length ? Math.round(tickets.reduce((sum, ticket) => sum + ticket.title.length, 0) / tickets.length) : 0;
  const base = Math.max(16, border + 4, Math.ceil(mean / 2) + 4);
  const nodeW = base + Math.round(Math.max(0, zoom - 1) * 6);

  // A gap is pure travel: every column of it is distance an edge has to cross, so the
  // gaps stay narrow and the spare width goes into the lanes instead. A gap also has
  // to hold one lane per edge that crosses it, or two wires share a cell and the
  // junction reads as one line where there are two.
  const lanes = lanesOf(skeleton);

  // Every box writes the tickets it unblocks on its own exit (`#397▸`), and a dependency
  // that skips a column is written at its entry, so the gap has to hold both the leading
  // reference and one lane per edge that crosses it.
  const lead = Math.max(0, ...tickets.map((ticket) => shortId(ticket.id).length)) + 1;

  const baseGap = Math.max(4, lead + lanes + 3, Math.round(3 * zoom));
  const budget = Math.max(nodeW, width - 2);
  const spareX = budget - (columns * nodeW + (columns - 1) * baseGap);
  const colGap = baseGap + (columns > 1 ? Math.max(0, Math.min(6, Math.floor(spareX / (columns - 1)))) : 0);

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
  // the header.
  const stacks = skeleton.layers.map((layer) => ({
    stack: layer.reduce((sum, node) => sum + heightOf(node.id), 0),
    count: layer.length,
  }));
  const natural = (gap: number) =>
    Math.max(0, ...stacks.map(({ stack, count }) => stack + gap * Math.max(0, count - 1)));
  const room = Math.max(0, height);
  let rowGap = 1;
  while (rowGap < 3 && natural(rowGap + 1) <= room) rowGap++;

  return layoutGraph(tickets, { nodeW, nodeH: 3, rowGap, colGap, heightOf, lead });
}

function scene(tickets: Ticket[], options: ViewOptions) {
  const zoom = options.zoom ?? DEFAULT_ZOOM;
  const boxed = zoom >= BOX_ZOOM;
  const area = mapArea(options.height);
  const layout = boxed ? boxLayout(tickets, zoom, options.width, area) : glyphLayout(tickets, zoom);
  // The map is placed inside its own rows; the panel's last rows belong to the legend.
  const { dx, dy } = viewOffsets(layout, options.selected, { ...options, height: area + 3 }, 2);
  return { zoom, boxed, layout, dx, dy, area };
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

/** Far out: the ticket's mark and its number, one row. The mark keeps its state colour
 *  and the number takes the accent when the ticket is selected, so selection is visible
 *  without inventing a state. */
function drawGlyph(frame: Frame, entry: Ticket, node: LayoutNode, frontier: Set<string>, selected: boolean) {
  frame.runs(
    node.x,
    node.y,
    [
      [`${statusGlyph(entry, frontier)} `, markRole(entry, frontier)],
      [shortId(entry.id), selected ? "selected" : "chrome"],
    ],
    node.w,
  );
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
  roles: Role[][];
  /** Cells the legend card covers: the map is not visible there, so a check that reads
   *  the map has to skip this rectangle. */
  legend?: Rect & { entries: LegendEntry[] };
  /** One panel rectangle per ticket, in panel coordinates. */
  hits: Target[];
  /** The map in layout coordinates: the boxes, the wires, and any warning. */
  layout: Layout;
  /** Cell offset from layout coordinates to panel coordinates: a caller working in the
   *  layout's cells adds this deliberately. */
  dx: number;
  dy: number;
  /** The view this painting was built for, every option resolved. */
  options: ResolvedView;
}

/**
 * The ticket a cell of a painting names, or none. Only a cell inside a ticket's rectangle
 * counts: a click beside a box must not select the nearest one, so the caller clears the
 * selection instead. Both the panel and the check read this one answer.
 */
export function ticketAt(painting: Painting, x: number, y: number): string | undefined {
  const pin = pinAt(painting.hits, x, y);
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

export function paintMap(tickets: Ticket[], options: ViewOptions): Painting {
  const view = viewOptions(options);
  const frame = new Frame(view.width, view.height);
  const map = scene(tickets, view);
  const frontier = frontierOf(tickets);
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const hits: Target[] = map.layout.nodes.map((node) => ({
    id: node.id,
    x: node.x + map.dx,
    y: node.y + map.dy,
    w: node.w,
    h: node.h,
  }));

  // The map owns the rows above the legend card; nothing the map draws may reach into
  // them, so a ticket that runs past the area is cut by the panel edge like a wide map
  // is cut by its side, and the wheel or a drag brings it back.
  frame.limit = 2 + map.area;

  // Every dependency is drawn, at every zoom: the arrows are the map, and a reader who
  // zooms out to see the whole graph still has to see who blocks whom.
  const arrows: Arrow[] = [];
  const refs: Label[] = [];
  for (const edge of map.layout.edges) {
    drawEdge(frame, edge, map.dx, map.dy, edgeRole(edge, view.selected), map.boxed ? "box" : "glyph", arrows, refs);
  }
  // A reference owns its cells: a later wire crossing them must not scribble over the
  // number, so every label goes on after the wires and before the arrowheads.
  for (const ref of refs) {
    frame.runs(ref.x, ref.y, [[ref.text, ref.role]], ref.text.length);
  }
  for (const arrow of arrows) {
    if (frame.cells[arrow.y]?.[arrow.x] === "─") frame.put(arrow.x, arrow.y, "▸", arrow.role);
  }

  for (const node of map.layout.nodes) {
    const entry = byId.get(node.id);
    if (!entry) continue;
    const placed = { ...node, x: node.x + map.dx, y: node.y + map.dy };
    const selected = node.id === view.selected;
    if (map.boxed) drawBox(frame, entry, placed, frontier, selected);
    else drawGlyph(frame, entry, placed, frontier, selected);
  }

  frame.blankRow(0);
  frame.blankRow(view.height - 2);
  frame.blankRow(view.height - 1);
  frame.limit = Number.POSITIVE_INFINITY;
  const cut = cutLabel(map.layout, map.dx, map.dy, view, map.area);
  const right = [cut, zoomLabel(map.zoom)].filter(Boolean).join(" ");
  header(frame, view.title, right);
  footer(frame, "wheel zoom  drag pans  enter open  q close");
  const legend = legendPlan(view.height);
  const card = drawLegend(frame, legend);
  if (map.layout.warnings.length) {
    const room = legend.entries.length ? view.width - legend.width - 3 : view.width - 2;
    frame.text(1, view.height - 2, clip(`! ${map.layout.warnings[0]}`, room), room, "warning");
  }
  return {
    rows: frame.rows(),
    roles: frame.roles,
    legend: card,
    hits,
    layout: map.layout,
    dx: map.dx,
    dy: map.dy,
    options: view,
  };
}

export function renderMap(tickets: Ticket[], options: ViewOptions): string {
  return paintMap(tickets, options).rows.join("\n");
}
