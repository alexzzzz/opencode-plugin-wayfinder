/**
 * The cell grid: glyph merging, text writing, line runs, clipping, wrapping and rows.
 *
 * Knows cells and roles only. Layout, legend and painting stay out of this module, so
 * the grid can be read and checked without a map.
 */

import { clusterWidth, displayWidth, graphemes } from "./width.ts";

export { clusterWidth, displayWidth, graphemes };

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

  /**
   * Blanks one cell and repairs the other half of any wide glyph it touched, so a
   * continuation cell never outlives its head or the other way round.
   */
  private erase(x: number, y: number) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const row = this.cells[y];
    const current = row[x];
    if (current === undefined) return;
    if (current === "") {
      const head = x > 0 ? row[x - 1] : undefined;
      if (head !== undefined && head !== "" && clusterWidth(head) === 2) {
        row[x - 1] = " ";
        this.roles[y][x - 1] = "chrome";
        this.masks[y][x - 1] = 0;
      }
    } else if (clusterWidth(current) === 2 && row[x + 1] === "") {
      row[x + 1] = " ";
      this.roles[y][x + 1] = "chrome";
      this.masks[y][x + 1] = 0;
    }
    row[x] = " ";
    this.roles[y][x] = "chrome";
    this.masks[y][x] = 0;
  }

  /**
   * Writes one glyph into one cell; a wide glyph reserves the next cell as an empty
   * continuation so the grid keeps one column per cell and rows keep their visual
   * width. Overwriting either half of a wide glyph clears the other half.
   */
  put(x: number, y: number, ch: string, role: Role = "chrome") {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || y >= this.limit) return;
    const width = clusterWidth(ch);
    if (width === 0) return;
    if (width === 2) {
      if (x + 1 >= this.width) return;
      this.erase(x, y);
      this.erase(x + 1, y);
      this.cells[y][x] = ch;
      this.roles[y][x] = role;
      this.masks[y][x] = 0;
      this.cells[y][x + 1] = "";
      this.roles[y][x + 1] = role;
      this.masks[y][x + 1] = 0;
      return;
    }
    this.erase(x, y);
    this.cells[y][x] = ch;
    this.roles[y][x] = role;
    this.masks[y][x] = BITS[ch] ?? 0;
  }

  /** Adds direction bits to a cell; the glyph follows the merged mask. */
  add(x: number, y: number, bits: number, role: Role = "chrome") {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || y >= this.limit) return;
    const current = this.cells[y][x];
    if (current === "" || (current !== undefined && clusterWidth(current) > 1)) this.erase(x, y);
    const next = this.masks[y][x] | bits;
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

  /**
   * Writes clusters left to right within [x, end), never splitting a wide cluster and
   * clipping it at the column edge. Returns the column after the last cluster and
   * whether the whole value fitted before the edge.
   */
  private draw(x: number, y: number, value: string, end: number, role: Role): { column: number; full: boolean } {
    let column = x;
    for (const cluster of graphemes(value)) {
      const width = clusterWidth(cluster);
      if (width === 0) {
        const previous = column - 1;
        const row = this.cells[y];
        if (row && previous >= 0 && previous < this.width) {
          const head = row[previous] === "" ? previous - 1 : previous;
          const glyph = head >= 0 ? row[head] : undefined;
          if (glyph !== undefined && glyph !== " ") row[head] = glyph + cluster;
        }
        continue;
      }
      if (column + width > end || column + width > this.width) return { column, full: false };
      if (column >= 0) this.put(column, y, cluster, role);
      column += width;
    }
    return { column, full: true };
  }

  text(x: number, y: number, value: string, max = this.width - x, role: Role = "chrome") {
    this.draw(x, y, value, Math.min(x + max, this.width), role);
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
      const fits = displayWidth(value) <= room;
      const text = fits ? value : clip(value, room);
      const written = this.draw(column, y, text, end, role);
      column = written.column;
      if (!fits || !written.full) break;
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
  if (displayWidth(value) <= width) return value;
  if (width === 1) return "…";
  let out = "";
  let used = 0;
  for (const cluster of graphemes(value)) {
    const clusterColumns = clusterWidth(cluster);
    if (used + clusterColumns > width - 1) break;
    out += cluster;
    used += clusterColumns;
  }
  return `${out}…`;
}

/**
 * Splits a title into lines no wider than `width`, breaking on spaces and, when a
 * single word is longer than a line, between whole grapheme clusters where the word
 * overflows. Nothing is dropped: a name is the one thing a box must never lose, so
 * the box grows instead.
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
    const wordWidth = displayWidth(word);
    if (line && displayWidth(line) + 1 + wordWidth > width) flush();
    if (wordWidth > width) {
      let chunk = "";
      let used = 0;
      for (const cluster of graphemes(word)) {
        const clusterColumns = clusterWidth(cluster);
        if (used > 0 && used + clusterColumns > width) {
          flush();
          line = chunk;
          chunk = "";
          used = 0;
        }
        chunk += cluster;
        used += clusterColumns;
      }
      flush();
      line = chunk;
      continue;
    }
    line = line ? `${line} ${word}` : word;
  }
  flush();
  return lines;
}
