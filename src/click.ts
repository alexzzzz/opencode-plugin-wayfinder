/**
 * The mouse click state machine, kept out of the TUI so it can be checked without a
 * terminal: a release resolves to a selection, an opening, a cleared selection, or nothing,
 * and it says what to remember for the next release.
 *
 * The handlers sit on the panel and on the spacer lines inside it, and a mouse event
 * bubbles, so every release is resolved twice. The second call carries no press, and it
 * must return the stored click untouched: clearing it there is what made a double click
 * select twice and open nothing.
 */

import { onChrome, ticketAt, type Painting } from "./render.ts";

/** A press that may still become a click: where it started and what was under it. */
export interface Press {
  x: number;
  y: number;
  /** The ticket under the press, if the press landed inside one. */
  id?: string;
  /** True once the pointer travelled far enough to be a pan. */
  moved: boolean;
  /** True when the press landed on chrome (legend, header, warning, footer or clipped row). */
  chrome?: boolean;
}

/** The last click, for the double click. */
export interface Click {
  id: string;
  at: number;
}

export interface Resolution {
  /** Ticket the release selects. */
  select?: string;
  /** Ticket the release opens, because it is the second click on the same block. */
  open?: string;
  /** The release landed on empty space: the map shows no selection at all. */
  clear?: boolean;
  /** The click to remember; absent when the pair is broken. */
  last?: Click;
}

/** How close two clicks on one block have to be to count as a double click. */
export const DOUBLE_CLICK_MS = 450;

/** How far a press may travel and still be a click rather than a pan, in cells. */
export const DRAG_CELLS = 1;

/**
 * The press a left click at a panel cell starts. A press on chrome (the legend card, the
 * header and clear row, the warning row, the footer or a clipped row) names no ticket,
 * and a release on it is not an empty-map click, so it neither selects nor clears
 * anything and opens nothing.
 */
export function pressAt(painting: Painting, x: number, y: number): Press {
  const chrome = onChrome(painting, x, y);
  return { x, y, id: chrome ? undefined : ticketAt(painting, x, y), moved: false, ...(chrome ? { chrome: true } : {}) };
}

export function resolveClick(press: Press | undefined, last: Click | undefined, now: number): Resolution {
  // A bubbled duplicate of the release that already resolved: keep what it recorded.
  if (!press) return { last };
  // A press on chrome is not the map: it keeps the selection, opens nothing and breaks a
  // pending double click instead of becoming a clear.
  if (press.chrome) return {};
  // A pan is not a click: it moves the map and leaves the selection alone.
  if (press.moved) return {};
  // A release on empty space takes the selection away. A block that stays bright after the
  // click that stepped off it reads as still chosen, and the keys would keep acting on it.
  if (!press.id) return { clear: true };
  if (last?.id === press.id && now - last.at <= DOUBLE_CLICK_MS) {
    return { select: press.id, open: press.id };
  }
  return { select: press.id, last: { id: press.id, at: now } };
}
