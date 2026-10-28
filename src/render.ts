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
  DETAIL_LAYOUT,
  OVERVIEW_LAYOUT,
  frontierOf,
  layoutGraph,
  type Layout,
  type LayoutEdge,
  type Ticket,
} from "./layout.ts";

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

export class Frame {
  readonly cells: string[][];
  /** Direction bits per cell, kept apart from the glyph so a single-direction end
   *  is not mistaken for a two-direction interior cell when it is merged again. */
  private readonly masks: number[][];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.cells = Array.from({ length: height }, () => Array.from({ length: width }, () => " "));
    this.masks = Array.from({ length: height }, () => Array.from({ length: width }, () => 0));
  }

  put(x: number, y: number, ch: string) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.cells[y][x] = ch;
    this.masks[y][x] = BITS[ch] ?? 0;
  }

  /** Adds direction bits to a cell; the glyph follows the merged mask. */
  add(x: number, y: number, bits: number) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const next = this.masks[y][x]! | bits;
    this.masks[y][x] = next;
    this.cells[y][x] = GLYPH[next] ?? this.cells[y][x];
  }

  /** Draws a line glyph, merging with whatever line was already in the cell. */
  line(x: number, y: number, ch: string) {
    const bits = BITS[ch];
    if (bits === undefined) {
      this.put(x, y, ch);
      return;
    }
    this.add(x, y, bits);
  }

  /** Horizontal run; the end cells get one direction, the middle cells both. */
  hRun(x1: number, x2: number, y: number) {
    const from = Math.min(x1, x2);
    const to = Math.max(x1, x2);
    for (let x = from; x <= to; x++) {
      this.add(x, y, (x > from ? W : 0) | (x < to ? E : 0));
    }
  }

  vRun(y1: number, y2: number, x: number) {
    const from = Math.min(y1, y2);
    const to = Math.max(y1, y2);
    for (let y = from; y <= to; y++) {
      this.add(x, y, (y > from ? N : 0) | (y < to ? S : 0));
    }
  }

  hLine(x1: number, x2: number, y: number) {
    this.hRun(x1, x2, y);
  }

  vLine(y1: number, y2: number, x: number) {
    this.vRun(y1, y2, x);
  }

  text(x: number, y: number, value: string, max = this.width - x) {
    let column = x;
    for (const ch of value) {
      if (column >= x + max || column >= this.width) return;
      if (column >= 0) this.put(column, y, ch);
      column += 1;
    }
  }

  rect(x: number, y: number, w: number, h: number, selected = false) {
    if (w < 2 || h < 2) return;
    for (let row = y + 1; row < y + h - 1; row++) {
      for (let column = x + 1; column < x + w - 1; column++) this.put(column, row, " ");
    }
    // Borders are drawn as line runs so a connector that already reached the edge
    // turns the frame into ├ or ┤ instead of stopping beside it.
    this.hRun(x, x + w - 1, y);
    this.hRun(x, x + w - 1, y + h - 1);
    this.vRun(y, y + h - 1, x);
    this.vRun(y, y + h - 1, x + w - 1);
    if (!selected) return;
    const DOUBLE: Record<string, string> = { "─": "═", "│": "║", "╭": "╔", "╮": "╗", "╰": "╚", "╯": "╝" };
    const remap = (column: number, row: number) => {
      const glyph = this.cells[row]?.[column];
      const doubled = glyph ? DOUBLE[glyph] : undefined;
      if (doubled) this.put(column, row, doubled);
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

  /** A frame with a title burned into the top border. */
  titled(x: number, y: number, w: number, h: number, title: string, selected = false) {
    this.rect(x, y, w, h, selected);
    this.text(x + 2, y, clip(title, Math.max(0, w - 4)));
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
        if (ch !== undefined) this.put(dx + x, dy + y, ch);
      }
    }
  }

  render(): string {
    return this.cells.map((row) => row.join("").replace(/\s+$/, "")).join("\n");
  }
}

export function clip(value: string, width: number): string {
  if (width <= 0) return "";
  if (value.length <= width) return value;
  if (width === 1) return "…";
  return `${value.slice(0, width - 1)}…`;
}

function statusGlyph(ticket: Ticket, frontier: Set<string>, selected: boolean): string {
  if (selected) return "▣";
  if (ticket.status === "closed") return "×";
  if (ticket.assignee) return "◐";
  if (frontier.has(ticket.id)) return "●";
  return "○";
}

function typeLetter(ticket: Ticket): string {
  return ticket.type[0].toUpperCase();
}

function statusCounts(tickets: Ticket[], frontier: Set<string>) {
  let ready = 0;
  let claimed = 0;
  let blocked = 0;
  let closed = 0;
  for (const ticket of tickets) {
    if (ticket.status === "closed") closed++;
    else if (ticket.assignee) claimed++;
    else if (frontier.has(ticket.id)) ready++;
    else blocked++;
  }
  return { ready, claimed, blocked, closed };
}

function header(frame: Frame, title: string, tickets: Ticket[], frontier: Set<string>, right: string) {
  const counts = statusCounts(tickets, frontier);
  const full = `● ${counts.ready} ready  ◐ ${counts.claimed} claimed  ○ ${counts.blocked} blocked  × ${counts.closed} done`;
  const short = `●${counts.ready} ◐${counts.claimed} ○${counts.blocked} ×${counts.closed}`;
  const summary = frame.width >= 96 ? full : short;
  const summaryX = frame.width - right.length - summary.length - 2;
  frame.text(summaryX, 0, summary);
  frame.text(frame.width - right.length - 1, 0, right);
  frame.text(1, 0, clip(title, Math.max(0, summaryX - 2)));
}

function footer(frame: Frame, keys: string) {
  frame.text(1, frame.height - 1, clip(keys, frame.width - 2));
}

function drawEdge(frame: Frame, edge: LayoutEdge, dx: number, dy: number) {
  for (let i = 0; i < edge.points.length - 1; i++) {
    const a = edge.points[i];
    const b = edge.points[i + 1];
    if (a.y === b.y) frame.hLine(a.x + dx, b.x + dx, a.y + dy);
    else frame.vLine(a.y + dy, b.y + dy, a.x + dx);
  }
}

export interface ViewOptions {
  width: number;
  height: number;
  title: string;
  selected: string;
  /** Mouse pan in cells, added to the automatic centring. */
  panX?: number;
  panY?: number;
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
  // Centre vertically when the graph nearly fills the panel; a short graph sits one
  // row under the header instead of floating in the middle of an empty box.
  const spare = Math.max(0, usable - layout.height);
  const centredY = top + (spare <= 4 ? Math.floor(spare / 2) : 1);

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
    dx: Math.min(Math.max(baseDx + panX, minDx), maxDx),
    dy: Math.min(Math.max(baseDy + panY, minDy), maxDy),
  };
}

export function renderOverview(tickets: Ticket[], options: ViewOptions): string {
  const frame = new Frame(options.width, options.height);
  const layout = layoutGraph(tickets, OVERVIEW_LAYOUT);
  const frontier = frontierOf(tickets);
  const { dx, dy } = viewOffsets(layout, options.selected, options, 2);

  // Only the selected ticket's own edges are drawn. Every edge at once measured a
  // hairball at 40 tickets (see the note on the prototype branch), and the shape of
  // the map survives without them: columns are dependency depth, glyphs are status.
  const visible = layout.edges.filter(
    (edge) => edge.from === options.selected || edge.to === options.selected,
  );

  for (const edge of visible) drawEdge(frame, edge, dx, dy);
  for (const node of layout.nodes) {
    const ticket = tickets.find((t) => t.id === node.id)!;
    frame.put(node.x + dx, node.y + dy, statusGlyph(ticket, frontier, ticket.id === options.selected));
  }

  frame.blankRow(0);
  frame.blankRow(options.height - 2);
  frame.blankRow(options.height - 1);
  header(frame, options.title, tickets, frontier, "overview");
  footer(frame, "enter open  f detail  ↑↓←→ move  r refresh  q close");
  if (layout.warnings.length) {
    frame.text(1, options.height - 2, clip(`! ${layout.warnings[0]}`, options.width - 2));
  }
  return frame.render();
}

function wrapAll(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= width) line = next;
    else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

/** Titles wrap instead of truncating: a wayfinder ticket is read by its name. */
function wrapTitle(text: string, width: number, maxLines: number): string[] {
  const lines = wrapAll(text, width);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const trimmed = kept[maxLines - 1]?.slice(0, Math.max(1, width - 1)) ?? "";
  kept[maxLines - 1] = `${trimmed}…`.slice(0, width);
  return kept;
}

export function renderDetail(tickets: Ticket[], options: ViewOptions): string {
  const frame = new Frame(options.width, options.height);
  const layout = layoutGraph(tickets, DETAIL_LAYOUT);
  const frontier = frontierOf(tickets);
  const focus = layout.byId.get(options.selected) ?? layout.nodes[0];
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const ticket = byId.get(focus.id)!;

  const compact = options.height < 18;
  const boxH = compact ? 3 : 5;
  const titleLines = compact ? 1 : 2;
  const boxW = Math.max(24, Math.min(34, Math.floor(options.width / 3) - 4));
  const titleW = boxW - 4;
  const gap = 4;
  const top = 1;
  const rowStep = boxH + 1;

  const blockers = ticket.blockedBy.filter((id) => byId.has(id));
  const blocked = tickets.filter((t) => t.blockedBy.includes(ticket.id)).map((t) => t.id);
  const rows = Math.max(1, blockers.length, blocked.length);

  const leftX = 0;
  const midX = boxW + gap;
  const rightX = midX + boxW + gap;

  // The neighbourhood is drawn at its natural size and then placed into the
  // viewport, so a list longer than the panel is reachable by panning instead of
  // being cut behind a "+N more".
  const content = new Frame(rightX + boxW, top + rows * rowStep + 1);
  const portRow = top + 1;
  const rowOf = (index: number) => top + index * rowStep + 1;
  const blockerRows = blockers.map((_, index) => rowOf(index));
  const blockedRows = blocked.map((_, index) => rowOf(index));

  // Connectors first, boxes after. Both stop on the border column, and the border
  // is drawn with the merging line writer, so the frame turns into ├ and ┤ where an
  // edge lands instead of leaving a gap next to it.
  if (blockerRows.length === 1 && blockerRows[0] === portRow) {
    content.hLine(leftX + boxW - 1, midX, portRow);
  } else if (blockerRows.length) {
    const busX = leftX + boxW + Math.floor(gap / 2);
    content.vLine(Math.min(portRow, ...blockerRows), Math.max(portRow, ...blockerRows), busX);
    for (const row of blockerRows) content.hLine(leftX + boxW - 1, busX, row);
    content.hLine(busX, midX, portRow);
  }

  if (blockedRows.length === 1 && blockedRows[0] === portRow) {
    content.hLine(midX + boxW - 1, rightX, portRow);
  } else if (blockedRows.length) {
    const busX = midX + boxW + Math.floor(gap / 2);
    content.vLine(Math.min(portRow, ...blockedRows), Math.max(portRow, ...blockedRows), busX);
    content.hLine(midX + boxW - 1, busX, portRow);
    for (const row of blockedRows) content.hLine(busX, rightX, row);
  }

  const drawBox = (entry: Ticket, x: number, y: number, selected: boolean) => {
    content.rect(x, y, boxW, boxH, selected);
    const mark = statusGlyph(entry, frontier, selected);
    const lines = wrapTitle(`${mark} ${typeLetter(entry)} ${entry.title}`, titleW, titleLines);
    lines.forEach((line, index) => content.text(x + 2, y + 1 + index, line));
    if (boxH > 3) {
      const who = entry.assignee ? ` @${entry.assignee}` : "";
      content.text(x + 2, y + boxH - 2, clip(`${entry.id.replace(/^gh:/, "#")} ${entry.type}${who}`, titleW));
    }
  };

  blockers.forEach((id, index) => {
    const entry = byId.get(id);
    if (entry) drawBox(entry, leftX, top + index * rowStep, false);
  });
  blocked.forEach((id, index) => {
    const entry = byId.get(id);
    if (entry) drawBox(entry, rightX, top + index * rowStep, false);
  });
  drawBox(ticket, midX, top, true);

  const spareX = Math.max(0, options.width - content.width);
  const dx = Math.min(Math.max(Math.floor(spareX / 2) + (options.panX ?? 0), 3 - content.width), options.width - 3);
  const dy = Math.min(Math.max(top + (options.panY ?? 0), 3 - content.height + 2), options.height - 4);
  frame.blit(content, dx, dy);

  frame.blankRow(0);
  frame.blankRow(options.height - 2);
  frame.blankRow(options.height - 1);
  const meta = `${ticket.id}  ${ticket.type}  ${ticket.status}${ticket.assignee ? `  @${ticket.assignee}` : ""}  ${blockers.length} blocked by · ${blocked.length} blocking`;
  frame.text(1, options.height - 2, clip(meta, options.width - 2));

  header(frame, options.title, tickets, frontier, "detail");
  footer(frame, "drag pans  enter open  f overview  tab next  q close");
  return frame.render();
}
