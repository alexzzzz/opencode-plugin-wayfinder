/**
 * What a scroll event means once a finger is on the screen.
 *
 * A wheel is notches: the pointer holds still and one event is one step. A touchscreen
 * turns a finger drag into a stream of scroll events at the finger, and the host reports
 * them exactly as it reports a wheel, so the only things left to tell the two apart are the
 * clock and the pointer. A stream that moves the pointer is a finger, a stream faster than
 * any thumb turns a wheel is a finger, and a lone notch is a wheel.
 *
 * Kept out of the TUI so the decision can be checked without a terminal.
 */

export type ScrollDirection = "up" | "down" | "left" | "right";

export interface ScrollEvent {
  x: number;
  y: number;
  direction: ScrollDirection;
}

/** Where the last scroll of a gesture landed, and the notches it has not spent yet. */
export interface WheelState {
  x: number;
  y: number;
  at: number;
  /** Zoom steps the gesture has collected and not applied, because it may be a drag. */
  notches: number;
}

export interface WheelResult {
  /** Cells the map moves under the pointer. */
  pan?: { x: number; y: number };
  /** Notches to spend now, because the gesture turned out to be a wheel. */
  zoom?: number;
  /** Notches to spend when nothing else arrives within `GESTURE_MS`. */
  later?: number;
  state?: WheelState;
}

/** A gesture that keeps sending events this fast is a finger: no thumb turns a wheel here. */
export const TOUCH_MS = 40;

/** A scroll that pauses longer than this ends its gesture; the next one starts over. */
export const GESTURE_MS = 140;

export function readScroll(state: WheelState | undefined, event: ScrollEvent, now: number): WheelResult {
  // A sideways wheel is a pan under every convention this map meets, and a finger does not
  // send one: there is no gesture to weigh.
  if (event.direction === "left" || event.direction === "right") {
    return { pan: { x: event.direction === "right" ? -1 : 1, y: 0 } };
  }

  const zoomStep = event.direction === "up" ? 1 : -1;
  if (!state || now - state.at > GESTURE_MS) {
    // The first event of a gesture: it may still be a wheel, so the zoom waits a moment.
    return { later: zoomStep, state: { x: event.x, y: event.y, at: now, notches: zoomStep } };
  }

  const moved = { x: event.x - state.x, y: event.y - state.y };
  const finger = now - state.at <= TOUCH_MS || moved.x !== 0 || moved.y !== 0;
  if (!finger) {
    // A wheel turned fast: spend the notch that was waiting as well, so none is lost.
    return { zoom: state.notches + zoomStep, state: undefined };
  }

  // A finger: the map follows it, and the notch that was waiting was never a zoom. A
  // terminal that keeps the pointer still still sends a direction, so that moves the map
  // one row the way the finger went.
  return {
    pan: moved.x !== 0 || moved.y !== 0 ? moved : { x: 0, y: -zoomStep },
    state: { x: event.x, y: event.y, at: now, notches: 0 },
  };
}
