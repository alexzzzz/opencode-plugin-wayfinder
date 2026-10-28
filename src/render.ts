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

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.cells = Array.from({ length: height }, () => Array.from({ length: width }, () => " "));
  }

  put(x: number, y: number, ch: string) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.cells[y][x] = ch;
  }

  /** Draws a line glyph, merging with whatever line was already in the cell. */
  line(x: number, y: number, ch: string) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const incoming = BITS[ch];
    if (incoming === undefined) {
      this.cells[y][x] = ch;
      return;
    }
    const existing = BITS[this.cells[y][x]] ?? 0;
    this.cells[y][x] = GLYPH[existing | incoming] ?? ch;
  }

  hLine(x1: number, x2: number, y: number) {
    for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) this.line(x, y, "─");
  }

  vLine(y1: number, y2: number, x: number) {
    for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) this.line(x, y, "│");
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
    const corners = selected
      ? { tl: "╔", tr: "╗", bl: "╚", br: "╝", h: "═", v: "║" }
      : { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" };
    this.put(x, y, corners.tl);
    this.put(x + w - 1, y, corners.tr);
    this.put(x, y + h - 1, corners.bl);
    this.put(x + w - 1, y + h - 1, corners.br);
    for (let i = 1; i < w - 1; i++) {
      this.put(x + i, y, corners.h);
      this.put(x + i, y + h - 1, corners.h);
    }
    for (let i = 1; i < h - 1; i++) {
      this.put(x, y + i, corners.v);
      this.put(x + w - 1, y + i, corners.v);
    }
    for (let row = y + 1; row < y + h - 1; row++) {
      for (let column = x + 1; column < x + w - 1; column++) this.put(column, row, " ");
    }
  }

  /** A frame with a title burned into the top border. */
  titled(x: number, y: number, w: number, h: number, title: string, selected = false) {
    this.rect(x, y, w, h, selected);
    this.text(x + 2, y, clip(title, Math.max(0, w - 4)));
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
  scrollX?: number;
  scrollY?: number;
}

function centreOn(layout: Layout, id: string, options: ViewOptions, top: number) {
  const node = layout.byId.get(id);
  if (!node) return { dx: 0, dy: top };
  const usable = options.height - top - 1;
  const maxDx = Math.max(0, layout.width - options.width + 2);
  const maxDy = Math.max(0, layout.height - usable);
  const wantDx = node.x + Math.floor(node.w / 2) - Math.floor(options.width / 2);
  const wantDy = node.y - Math.floor(usable / 2);
  return {
    dx: -Math.min(Math.max(wantDx, 0), maxDx),
    dy: top - Math.min(Math.max(wantDy, 0), maxDy),
  };
}

export function renderOverview(tickets: Ticket[], options: ViewOptions): string {
  const frame = new Frame(options.width, options.height);
  const layout = layoutGraph(tickets, OVERVIEW_LAYOUT);
  const frontier = frontierOf(tickets);
  const { dx, dy } = centreOn(layout, options.selected, options, 2);

  // Only the selected ticket's own edges are drawn. Every edge at once measured a
  // hairball at 40 tickets (see the note on the prototype branch), and the shape of
  // the map survives without them: columns are dependency depth, glyphs are status.
  const visible = layout.edges.filter(
    (edge) => edge.from === options.selected || edge.to === options.selected,
  );

  for (const edge of visible) drawEdge(frame, edge, dx + (options.scrollX ?? 0), dy + (options.scrollY ?? 0));
  for (const node of layout.nodes) {
    const ticket = tickets.find((t) => t.id === node.id)!;
    frame.put(node.x + dx + (options.scrollX ?? 0), node.y + dy + (options.scrollY ?? 0), statusGlyph(ticket, frontier, ticket.id === options.selected));
  }

  header(frame, options.title, tickets, frontier, "overview");
  footer(frame, "enter open  f detail  ↑↓←→ move  r refresh  q close");
  if (layout.warnings.length) {
    frame.text(1, options.height - 2, clip(`! ${layout.warnings[0]}`, options.width - 2));
  }
  return frame.render();
}

export function renderDetail(tickets: Ticket[], options: ViewOptions): string {
  const frame = new Frame(options.width, options.height);
  const layout = layoutGraph(tickets, DETAIL_LAYOUT);
  const frontier = frontierOf(tickets);
  const focus = layout.byId.get(options.selected) ?? layout.nodes[0];
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const ticket = byId.get(focus.id)!;

  const boxW = Math.max(14, Math.min(22, Math.floor((options.width - 12) / 3)));
  const boxH = 3;
  const gap = Math.max(4, Math.floor((options.width - boxW * 3) / 2));
  const leftX = 0;
  const midX = boxW + gap;
  const rightX = midX + boxW + gap;
  const top = 2;
  const rowStep = boxH + 1;
  const room = Math.max(1, Math.floor((options.height - top - 3) / rowStep));
  const portRow = top + 1;

  const blockers = ticket.blockedBy.filter((id) => byId.has(id));
  const blocked = tickets.filter((t) => t.blockedBy.includes(ticket.id)).map((t) => t.id);
  const blockerRows = blockers.slice(0, room).map((_, index) => top + index * rowStep + 1);
  const blockedRows = blocked.slice(0, room).map((_, index) => top + index * rowStep + 1);

  // Edges first, boxes after: boxes clear their interior, so anything drawn under
  // them disappears instead of leaking through.
  if (blockerRows.length === 1 && blockerRows[0] === portRow) {
    frame.hLine(leftX + boxW, midX - 2, portRow);
  } else if (blockerRows.length) {
    const busX = leftX + boxW + Math.floor(gap / 2);
    frame.vLine(Math.min(portRow, ...blockerRows), Math.max(portRow, ...blockerRows), busX);
    for (const row of blockerRows) {
      frame.hLine(leftX + boxW, busX - 1, row);
      frame.line(busX, row, "├");
    }
    frame.hLine(busX + 1, midX - 2, portRow);
    frame.line(busX, portRow, "├");
  }
  if (blockerRows.length) frame.put(midX - 1, portRow, "▶");

  if (blockedRows.length === 1 && blockedRows[0] === portRow) {
    frame.hLine(midX + boxW, rightX - 2, portRow);
    frame.put(rightX - 1, portRow, "▶");
  } else if (blockedRows.length) {
    const busX = midX + boxW + Math.floor(gap / 2);
    frame.vLine(Math.min(portRow, ...blockedRows), Math.max(portRow, ...blockedRows), busX);
    frame.hLine(midX + boxW, busX - 1, portRow);
    frame.line(busX, portRow, "┤");
    for (const row of blockedRows) {
      frame.hLine(busX + 1, rightX - 2, row);
      frame.line(busX, row, "├");
      frame.put(rightX - 1, row, "▶");
    }
  }

  const drawColumn = (ids: string[], x: number) => {
    ids.slice(0, room).forEach((id, index) => {
      const neighbour = byId.get(id);
      if (!neighbour) return;
      const y = top + index * rowStep;
      const mark = statusGlyph(neighbour, frontier, false);
      frame.titled(x, y, boxW, boxH, `${mark} ${typeLetter(neighbour)} ${neighbour.title}`);
      frame.text(x + 2, y + 1, clip(neighbour.id, boxW - 4));
    });
    if (ids.length > room) {
      frame.text(x + 1, top + room * rowStep, `+${ids.length - room} more`);
    }
  };

  drawColumn(blockers, leftX);
  drawColumn(blocked, rightX);
  frame.titled(midX, top, boxW, boxH, `${statusGlyph(ticket, frontier, true)} ${typeLetter(ticket)} ${ticket.title}`, true);
  frame.text(midX + 2, top + 1, clip(`${ticket.id} · ${ticket.type}`, boxW - 4));

  const meta = `${ticket.id}  ${ticket.type}  ${ticket.status}${ticket.assignee ? `  @${ticket.assignee}` : ""}`;
  frame.text(1, options.height - 2, clip(meta, options.width - 2));

  header(frame, options.title, tickets, frontier, "detail");
  footer(frame, "enter open  f overview  tab next  q close");
  return frame.render();
}
