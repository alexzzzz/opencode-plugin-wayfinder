/**
 * Zoom-to-cursor maths: which ticket the pointer is over, and the screen cell
 * that has to stay put when the spacing changes.
 *
 * A pin keeps the content point under the pointer. Inside a box the point is a
 * fraction of the box, so it scales with the box; outside every box it is a cell
 * offset from the nearest one, because there is no box to scale.
 */

import type { Point } from "./layout.ts";

/** Screen rectangle of one ticket: a glyph cell at the mark level, a box at the box level. */
export interface Target {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Pin {
  readonly id: string;
  readonly dx: number;
  readonly dy: number;
  /** Set only when the pointer is inside the target. */
  readonly fx?: number;
  readonly fy?: number;
}

/** The target under the pointer, or the nearest one within `radius` cells. */
export function pinAt(targets: readonly Target[], x: number, y: number, radius = 8): Pin | undefined {
  let best: Target | undefined;
  let bestDistance = radius + 1;
  for (const target of targets) {
    const gapX =
      x < target.x ? target.x - x : x >= target.x + target.w ? x - (target.x + target.w - 1) : 0;
    const gapY =
      y < target.y ? target.y - y : y >= target.y + target.h ? y - (target.y + target.h - 1) : 0;
    const distance = gapX + gapY;
    if (distance < bestDistance) {
      best = target;
      bestDistance = distance;
    }
  }
  if (!best) return undefined;

  const dx = x - best.x;
  const dy = y - best.y;
  const inside = dx >= 0 && dx < best.w && dy >= 0 && dy < best.h;
  return inside ? { id: best.id, dx, dy, fx: dx / best.w, fy: dy / best.h } : { id: best.id, dx, dy };
}

/** Screen cell the pinned point has to land on after the layout changed. */
export function pinnedCell(pin: Pin, target: Target): Point {
  return {
    x: pin.fx === undefined ? target.x + pin.dx : target.x + pin.fx * target.w,
    y: pin.fy === undefined ? target.y + pin.dy : target.y + pin.fy * target.h,
  };
}

/**
 * Pan that puts the pinned point back under the pointer. Whole cells only: a
 * fractional offset lands between grid columns and the ticket is drawn nowhere.
 */
export function panToPin(pin: Pin, target: Target, pointer: Point): Point {
  const cell = pinnedCell(pin, target);
  return { x: Math.round(pointer.x - cell.x), y: Math.round(pointer.y - cell.y) };
}
