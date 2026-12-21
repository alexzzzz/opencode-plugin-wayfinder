/**
 * The legend card: planning its rows for the panel height and drawing it in the
 * bottom-right corner on top of the map.
 */

import type { Frame, Role } from "./grid.ts";
import { displayWidth } from "./width.ts";

/**
 * The key for the marks: a card in the bottom-right corner, one entry per row, drawn
 * last so it sits on top of the map. A ticket behind the card is off the visible map:
 * pointer and wheel resolution ignore the card's cells rather than naming that ticket.
 *
 * The statuses are the map's own language and stay longest; `map` and `selected` are the
 * extras, and a short panel drops them before it drops a status, and drops the card
 * entirely when even the statuses would leave too little room for the map.
 */
export interface LegendEntry {
  /** The mark, in the colour the map paints that state. */
  mark: string;
  /** The word, in the colour the map paints a block in that state. */
  word: string;
  role: Role;
  /** The colour of the block's frame, which is what the word wears. */
  wordRole: Role;
}

export interface Legend {
  entries: LegendEntry[];
  /** Card width, frame included. */
  width: number;
  /** Card height, frame included. */
  height: number;
}

export function legendPlan(height: number): Legend {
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
    width: Math.max(...entries.map(({ mark, word }) => displayWidth(mark) + 1 + displayWidth(word))) + 4,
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

export function drawLegend(frame: Frame, legend: Legend): (Rect & { entries: LegendEntry[] }) | undefined {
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
