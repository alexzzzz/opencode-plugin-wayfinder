/**
 * Wheel zoom maths, kept away from the renderer so it can be checked on its own.
 *
 * Zoom is a spacing scale the renderer applies to its layout, not a bitmap
 * scale: a glyph stays one cell and a box keeps crisp text, while the graph gets
 * more cells between nodes instead. Steps are fixed, so one wheel notch lands on
 * the same factor whichever way the wheel is turned.
 */

export const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3] as const;
export const DEFAULT_ZOOM = 1;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_ZOOM;
  return Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1]!, Math.max(ZOOM_STEPS[0]!, zoom));
}

/** One wheel notch: a positive direction zooms in, a negative one zooms out. */
export function stepZoom(zoom: number, direction: number): number {
  if (direction === 0) return clampZoom(zoom);
  const current = clampZoom(zoom);
  const nearest = ZOOM_STEPS.reduce(
    (best, step) => (Math.abs(step - current) < Math.abs(best - current) ? step : best),
    ZOOM_STEPS[0]!,
  );
  const index = ZOOM_STEPS.indexOf(nearest);
  const next = Math.min(ZOOM_STEPS.length - 1, Math.max(0, index + (direction > 0 ? 1 : -1)));
  return ZOOM_STEPS[next]!;
}

/** Cells for a base spacing at this zoom, never below `min`. */
export function spaced(base: number, zoom: number, min = 1): number {
  return Math.max(min, Math.round(base * clampZoom(zoom)));
}

export function isDefaultZoom(zoom: number): boolean {
  return clampZoom(zoom) === DEFAULT_ZOOM;
}

/** `1x`, `1.5x`, `0.75x`: short enough for the header. */
export function formatZoom(zoom: number): string {
  const value = clampZoom(zoom);
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0$/, "")}x`;
}
