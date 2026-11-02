/**
 * Mouse pan maths, kept away from the renderer so it can be checked on its own.
 *
 * A drag is a grab: the offset at the moment the button went down, plus the
 * distance the pointer travelled since. Releasing forgets the grab.
 */

export interface Pan {
  readonly x: number;
  readonly y: number;
}

export interface Grab {
  readonly x: number;
  readonly y: number;
  readonly pan: Pan;
}

export const NO_PAN: Pan = { x: 0, y: 0 };

export function beginGrab(pan: Pan, x: number, y: number): Grab {
  return { x, y, pan };
}

export function dragTo(grab: Grab, x: number, y: number): Pan {
  return { x: grab.pan.x + (x - grab.x), y: grab.pan.y + (y - grab.y) };
}

/**
 * Keeps roughly the same slice of the graph on screen when the zoom changes:
 * the offset is measured in cells, so it moves with the spacing.
 */
export function scalePan(pan: Pan, ratio: number): Pan {
  if (!Number.isFinite(ratio) || ratio <= 0) return pan;
  return { x: Math.round(pan.x * ratio), y: Math.round(pan.y * ratio) };
}
