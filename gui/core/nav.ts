/**
 * Arrow-key navigation over the drawn map: a press moves the selection to the block a
 * reader would point at with their finger, not to the next id in a list. The geometry is
 * the one on screen, so a zoom or a pan changes the answer the same way it changes what
 * the eye sees.
 *
 * The rules are the ones a person follows without thinking:
 * - the target has to lie in the pressed direction, judged by the block's centre;
 * - a block in the same row (or column) wins over a diagonal one, even if the diagonal
 *   one starts closer, because the eye reads the row as the line to follow;
 * - among equals, the nearest along the axis wins;
 * - nothing lies that way: the selection stays, because a wrap to the far side of the
 *   map reads as a jump into nowhere.
 */

/** A ticket's rectangle on the map. The TUI passes screen cells, the GUI world points. */
export interface Target {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type Direction = "up" | "down" | "left" | "right";

/** Distance between two spans on one axis; zero when they overlap. */
function gap(a0: number, a1: number, b0: number, b1: number): number {
  if (b0 > a1) return b0 - a1;
  if (b1 < a0) return a0 - b1;
  return 0;
}

/** How far apart two blocks are along the pressed axis, near edge to near edge. */
function ahead(from: Target, to: Target, direction: Direction): number {
  if (direction === "right") return Math.max(0, to.x - (from.x + from.w));
  if (direction === "left") return Math.max(0, from.x - (to.x + to.w));
  if (direction === "down") return Math.max(0, to.y - (from.y + from.h));
  return Math.max(0, from.y - (to.y + to.h));
}

/** True when the other block's centre is on the pressed side of this one's centre. */
function isAhead(from: Target, to: Target, direction: Direction): boolean {
  const fromX = from.x + from.w / 2;
  const fromY = from.y + from.h / 2;
  const toX = to.x + to.w / 2;
  const toY = to.y + to.h / 2;
  if (direction === "right") return toX > fromX;
  if (direction === "left") return toX < fromX;
  if (direction === "down") return toY > fromY;
  return toY < fromY;
}

/** The block a press should land on, or nothing when the pressed side is empty. */
export function step(targets: readonly Target[], from: string, direction: Direction): string | undefined {
  const origin = targets.find((target) => target.id === from);
  if (!origin) return undefined;

  let best: { id: string; cost: number; offset: number } | undefined;
  for (const target of targets) {
    if (target.id === from || !isAhead(origin, target, direction)) continue;

    const primary = ahead(origin, target, direction);
    // A block on the same row or column crosses the pressed side with no sideways
    // distance at all, and that is what makes the arrow feel like it follows the row.
    const sideways =
      direction === "left" || direction === "right"
        ? gap(origin.y, origin.y + origin.h, target.y, target.y + target.h)
        : gap(origin.x, origin.x + origin.w, target.x, target.x + target.w);
    const offset =
      direction === "left" || direction === "right"
        ? Math.abs(target.y + target.h / 2 - (origin.y + origin.h / 2))
        : Math.abs(target.x + target.w / 2 - (origin.x + origin.w / 2));
    const cost = primary + sideways * 2 + offset * 0.5;

    if (
      !best ||
      cost < best.cost - 0.001 ||
      (Math.abs(cost - best.cost) <= 0.001 && offset < best.offset)
    ) {
      best = { id: target.id, cost, offset };
    }
  }
  return best?.id;
}
