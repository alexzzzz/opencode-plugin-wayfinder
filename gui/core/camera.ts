/**
 * Camera maths for the desktop map: world points in, view points out.
 *
 * World coordinates are the layout's own points at zoom 1. The camera is the affine
 * transform `view = world * zoom + offset`. Keeping this pure makes the pointer anchor
 * of a zoom, the fit bounds and the pan clamp checkable without the host.
 */

import type { MapBounds, Point, Rect } from "./map-layout.ts";

export interface Camera {
  /** View-space x of world origin. */
  x: number;
  /** View-space y of world origin. */
  y: number;
  zoom: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export const MIN_ZOOM = 0.3;
export const MAX_ZOOM = 2.5;
export const FIT_MARGIN = 36;
export const FIT_MAX_ZOOM = 1;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function worldToView(camera: Camera, point: Point): Point {
  return {
    x: point.x * camera.zoom + camera.x,
    y: point.y * camera.zoom + camera.y,
  };
}

export function viewToWorld(camera: Camera, point: Point): Point {
  return {
    x: (point.x - camera.x) / camera.zoom,
    y: (point.y - camera.y) / camera.zoom,
  };
}

/** Zooms to an absolute factor while keeping the world point under `anchor` fixed. */
export function zoomAt(camera: Camera, anchor: Point, nextZoom: number): Camera {
  const zoom = clampZoom(nextZoom);
  if (zoom === camera.zoom) return camera;
  const world = viewToWorld(camera, anchor);
  return {
    zoom,
    x: anchor.x - world.x * zoom,
    y: anchor.y - world.y * zoom,
  };
}

export function zoomBy(camera: Camera, anchor: Point, factor: number): Camera {
  if (!Number.isFinite(factor) || factor <= 0) return camera;
  return zoomAt(camera, anchor, camera.zoom * factor);
}

/** Fits the whole map inside the viewport with a margin, never zooming past 1x. */
export function fitCamera(bounds: MapBounds, viewport: Viewport, margin = FIT_MARGIN, maxZoom = FIT_MAX_ZOOM): Camera {
  const width = Math.max(1, viewport.width - margin * 2);
  const height = Math.max(1, viewport.height - margin * 2);
  const zoom = clampZoom(Math.min(maxZoom, Math.min(width / Math.max(1, bounds.width), height / Math.max(1, bounds.height))));
  return {
    zoom,
    x: (viewport.width - (bounds.minX + bounds.maxX) * zoom) / 2,
    y: (viewport.height - (bounds.minY + bounds.maxY) * zoom) / 2,
  };
}

/** Centres a rectangle at a zoom, without clamping. */
export function centerOn(rect: Rect, viewport: Viewport, zoom: number): Camera {
  const factor = clampZoom(zoom);
  return {
    zoom: factor,
    x: viewport.width / 2 - (rect.x + rect.w / 2) * factor,
    y: viewport.height / 2 - (rect.y + rect.h / 2) * factor,
  };
}

/**
 * Keeps the map in reach. A map smaller than the viewport may slide inside the margin
 * but never leaves it; a larger map may be panned until each edge reaches the margin.
 */
export function clampCamera(camera: Camera, bounds: MapBounds, viewport: Viewport, margin = FIT_MARGIN): Camera {
  const zoom = clampZoom(camera.zoom);
  const horizontal = Math.min(margin, Math.max(0, viewport.width) / 4);
  const vertical = Math.min(margin, Math.max(0, viewport.height) / 4);
  const scaledW = bounds.width * zoom;
  const scaledH = bounds.height * zoom;

  let minX: number;
  let maxX: number;
  if (scaledW <= viewport.width - horizontal * 2) {
    minX = horizontal - bounds.minX * zoom;
    maxX = viewport.width - horizontal - bounds.maxX * zoom;
  } else {
    minX = viewport.width - horizontal - bounds.maxX * zoom;
    maxX = horizontal - bounds.minX * zoom;
  }
  let minY: number;
  let maxY: number;
  if (scaledH <= viewport.height - vertical * 2) {
    minY = vertical - bounds.minY * zoom;
    maxY = viewport.height - vertical - bounds.maxY * zoom;
  } else {
    minY = viewport.height - vertical - bounds.maxY * zoom;
    maxY = vertical - bounds.minY * zoom;
  }
  // Degenerate viewports (before the first layout) must not produce NaN bounds.
  const looseX = minX > maxX;
  const looseY = minY > maxY;
  const x = looseX ? (minX + maxX) / 2 : Math.min(maxX, Math.max(minX, camera.x));
  const y = looseY ? (minY + maxY) / 2 : Math.min(maxY, Math.max(minY, camera.y));
  return { x, y, zoom };
}

export function panCamera(camera: Camera, dx: number, dy: number, bounds: MapBounds, viewport: Viewport, margin = FIT_MARGIN): Camera {
  return clampCamera({ ...camera, x: camera.x + dx, y: camera.y + dy }, bounds, viewport, margin);
}

/**
 * Returns the smallest camera translation that brings a card inside the stage margin,
 * without changing zoom. A card already inside the margin leaves the camera untouched.
 */
export function revealCamera(
  camera: Camera,
  rect: Pick<Rect, "x" | "y" | "w" | "h">,
  bounds: MapBounds,
  viewport: Viewport,
  margin = FIT_MARGIN,
): Camera {
  const zoom = camera.zoom;
  const left = rect.x * zoom + camera.x;
  const right = (rect.x + rect.w) * zoom + camera.x;
  const top = rect.y * zoom + camera.y;
  const bottom = (rect.y + rect.h) * zoom + camera.y;
  const horizontal = Math.min(margin, Math.max(0, viewport.width) / 4);
  const vertical = Math.min(margin, Math.max(0, viewport.height) / 4);

  let dx = 0;
  let dy = 0;
  if (left < horizontal) dx = horizontal - left;
  else if (right > viewport.width - horizontal) dx = viewport.width - horizontal - right;
  if (top < vertical) dy = vertical - top;
  else if (bottom > viewport.height - vertical) dy = viewport.height - vertical - bottom;
  if (dx === 0 && dy === 0) return camera;
  return clampCamera({ x: camera.x + dx, y: camera.y + dy, zoom }, bounds, viewport, margin);
}

/**
 * The camera a map opens on: the whole map when it fits at a readable scale, otherwise
 * 1x centred on the opening selection so its title is legible from the first frame.
 */
export function initialCamera(bounds: MapBounds, selected: Rect | undefined, viewport: Viewport): Camera {
  const fit = clampCamera(fitCamera(bounds, viewport), bounds, viewport);
  if (fit.zoom >= 0.72 || !selected) return fit;
  return clampCamera(centerOn(selected, viewport, 1), bounds, viewport);
}

/** World rectangle currently visible in view space, with an optional margin. */
export function visibleWorld(camera: Camera, viewport: Viewport, margin = 0): { minX: number; minY: number; maxX: number; maxY: number } {
  const topLeft = viewToWorld(camera, { x: -margin, y: -margin });
  const bottomRight = viewToWorld(camera, { x: viewport.width + margin, y: viewport.height + margin });
  return { minX: topLeft.x, minY: topLeft.y, maxX: bottomRight.x, maxY: bottomRight.y };
}
