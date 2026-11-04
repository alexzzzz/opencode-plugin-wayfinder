/**
 * Checks what a scroll event means, because a touchscreen and a wheel arrive the same way:
 * - a lone notch waits a moment and then zooms;
 * - a fast run at a still pointer is a wheel and spends every notch;
 * - a run that moves the pointer is a finger and pans the map by that movement;
 * - a run too fast for a thumb pans even when the terminal holds the pointer still;
 * - a sideways wheel pans, and a pause ends the gesture.
 */

import { GESTURE_MS, TOUCH_MS, readScroll, type ScrollEvent, type WheelState } from "../src/wheel.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const at = (x: number, y: number, direction: ScrollEvent["direction"]): ScrollEvent => ({ x, y, direction });
const show = (value: unknown) => JSON.stringify(value);

// A lone notch: nothing happens yet, and the zoom is offered for later.
const first = readScroll(undefined, at(10, 5, "up"), 1000);
check(`a lone notch waits and zooms in later (${show(first)})`, first.later === 1 && first.zoom === undefined && first.pan === undefined);
const down = readScroll(undefined, at(10, 5, "down"), 1000);
check(`a notch down zooms out later (got ${down.later})`, down.later === -1);

// A wheel turned fast: the second notch lands 60 ms later at the same cell, and it spends
// the notch that was waiting too, so a turn of two notches zooms twice.
const second = readScroll(first.state, at(10, 5, "up"), 1060);
check(`a fast wheel spends both notches (got ${second.zoom})`, second.zoom === 2 && second.pan === undefined);
check("a wheel notch is not panned", second.pan === undefined);

// A finger: the events arrive as fast as a finger moves and the pointer travels with them.
const dragStart = readScroll(undefined, at(40, 20, "down"), 2000);
const dragged = readScroll(dragStart.state, at(40, 23, "down"), 2060);
check(`a finger pans by the cells it moved (${show(dragged.pan)})`, dragged.pan?.x === 0 && dragged.pan?.y === 3);
check("a finger never zooms", dragged.zoom === undefined && dragged.later === undefined);
const draggedOn = readScroll(dragged.state, at(42, 27, "down"), 2120);
check(
  `the next move pans from where the finger was (${show(draggedOn.pan)})`,
  draggedOn.pan?.x === 2 && draggedOn.pan?.y === 4,
);

// A terminal that reports a finger at one cell: the clock is all that is left, and a stream
// this fast is not a thumb on a wheel.
const stillStart = readScroll(undefined, at(7, 7, "down"), 3000);
const still = readScroll(stillStart.state, at(7, 7, "down"), 3000 + TOUCH_MS);
check(`a still pointer that repeats this fast pans (${show(still.pan)})`, still.pan?.x === 0 && still.pan?.y === 1);
check("a still pointer this fast does not zoom", still.zoom === undefined && still.later === undefined);

// A sideways wheel is a pan, and it needs no verdict.
const sideways = readScroll(undefined, at(7, 7, "right"), 4000);
check(`a sideways wheel pans (${show(sideways.pan)})`, sideways.pan?.x === -1 && sideways.pan?.y === 0);
const leftward = readScroll(undefined, at(7, 7, "left"), 4000);
check(`a wheel the other way pans back (${show(leftward.pan)})`, leftward.pan?.x === 1);

// A pause ends the gesture: the next notch is a lone notch again.
const resumed = readScroll(first.state, at(10, 5, "up"), 1000 + GESTURE_MS + 1);
check(`a pause starts a new gesture (got later ${resumed.later})`, resumed.later === 1 && resumed.zoom === undefined);

// The whole wheel sequence as the panel sees it: one zoom after the pause, two while the
// wheel is still turning, and nothing panned.
let state: WheelState | undefined;
const zooms: number[] = [];
const pans: number[] = [];
const feed = (event: ScrollEvent, now: number) => {
  const result = readScroll(state, event, now);
  state = result.state;
  if (result.zoom !== undefined) zooms.push(result.zoom);
  if (result.pan) pans.push(result.pan.y);
  return result;
};
feed(at(30, 30, "up"), 5000);
feed(at(30, 30, "up"), 5060);
feed(at(30, 30, "up"), 5120);
const settled = readScroll(state, at(30, 30, "up"), 5500);
check("a wheel turn zooms, in pairs and then alone", zooms.join(",") === "2" && settled.later === 1);
check("a wheel turn never pans", pans.length === 0);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
