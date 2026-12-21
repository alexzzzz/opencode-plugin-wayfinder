/**
 * The cell grid: glyph merging, text writing, line runs, clipping, wrapping and rows.
 *
 * Knows cells and roles only. Layout, legend and painting stay out of this module, so
 * the grid can be read and checked without a map.
 */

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
