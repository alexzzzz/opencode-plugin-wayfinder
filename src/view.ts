/**
 * View maths kept away from the plugin entry point so checks can import it without
 * Solid or plugin state: keeping the eye's ticket in place when the selection moves,
 * and stepping the zoom around a pointer.
 *
 * Both functions take paintings as values, so a caller can make the call with its own
 * pair instead of reading the panel's state.
 */

import { panToPin } from "./cursor.ts";
import { scalePan, type Pan } from "./pan.ts";
import { onChrome, pinInPainting, type Painting } from "./render.ts";

/**
 * The pan that keeps a block under the pointer when the selection changes: `painting` is
 * the frame on screen, `target` the painting of the view being selected, and the pan is the
 * one that frame was painted with. Each side is one painting, so the distance is read from
 * one layout pass per view.
 */
export function compensation(painting: Painting, target: Painting, anchor: string | undefined): Pan | undefined {
  const was = anchor ? painting.hits.find((hit) => hit.id === anchor) : undefined;
  const now = anchor ? target.hits.find((hit) => hit.id === anchor) : undefined;
  if (!was || !now || (was.x === now.x && was.y === now.y)) return undefined;
  return {
    x: painting.options.panX + (was.x - now.x),
    y: painting.options.panY + (was.y - now.y),
  };
}

/**
 * One zoom step at a pointer inside a painting. The ticket under the pointer stays under
 * it: the pin is a fraction of the ticket's box, so it scales with the box, and a pointer
 * that is near no ticket falls back to keeping the pan relative to the spacing.
 *
 * `unpanned` is the same map at the new zoom with no pan of its own, which is the frame the
 * landing point is measured against.
 */
export function zoomAt(
  painting: Painting,
  unpanned: Painting,
  pointer: { x: number; y: number },
): { zoom: number; pan: Pan } {
  const from = painting.options.zoom;
  const to = unpanned.options.zoom;
  const offset = { x: painting.options.panX, y: painting.options.panY };
  // Chrome is not a map cell: a wheel over the legend, header, warning, footer or a
  // clipped row neither zooms nor anchors on the ticket hidden underneath.
  if (onChrome(painting, pointer.x, pointer.y)) return { zoom: from, pan: offset };
  const pin = pinInPainting(painting, pointer.x, pointer.y);
  const target = pin ? unpanned.hits.find((hit) => hit.id === pin.id) : undefined;
  if (!pin || !target) return { zoom: to, pan: scalePan(offset, to / from) };
  return { zoom: to, pan: panToPin(pin, target, pointer) };
}
