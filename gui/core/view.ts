/**
 * View-space geometry for the desktop map: the rectangles the renderer draws and the
 * single hit-test seam shared by pointer down, pointer move and hover.
 *
 * Cards are full boxes at box zoom and compact chips below MARK_ZOOM. Rendering and hit
 * testing both call the same rectangle functions, so the visible target and the clickable
 * target cannot disagree at either level.
 */

import { worldToView, type Camera } from "./camera.ts";
import type { BoxRect, MapLayout, MapNode } from "./map-layout.ts";
import { shortId, type Point } from "./model.ts";

/** Below this zoom a ticket is a compact mark chip instead of a full card. */
export const MARK_ZOOM = 0.72;

/** The scaled card rectangle before pixel rounding. */
export function screenRect(node: MapNode, camera: Camera): BoxRect {
  const topLeft = worldToView(camera, { x: node.x, y: node.y });
  return {
    x: topLeft.x,
    y: topLeft.y,
    w: node.w * camera.zoom,
    h: node.h * camera.zoom,
  };
}

/** The rounded full-card rectangle the renderer draws and the pointer tests. */
export function boxRect(node: MapNode, camera: Camera): BoxRect {
  const rect = screenRect(node, camera);
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    w: Math.round(rect.w),
    h: Math.round(rect.h),
  };
}

/** Screen rectangle of a compact mark chip, shared by rendering and hit-testing. */
export function markRect(node: MapNode, camera: Camera): BoxRect {
  const tag = shortId(node.id);
  const w = Math.max(42, Math.round(20 + tag.length * 6.8));
  const h = 22;
  const rect = screenRect(node, camera);
  return {
    x: Math.round(rect.x + (rect.w - w) / 2),
    y: Math.round(rect.y + (rect.h - h) / 2),
    w,
    h,
  };
}

function contains(rect: BoxRect, point: Point): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
}

/**
 * The ticket drawn under a view-space point at the current zoom. Topmost (last drawn)
 * wins. At the mark level only the chip rectangle is a hit; the empty space around it
 * belongs to no ticket.
 */
export function hitTicket(layout: MapLayout, camera: Camera, point: Point): MapNode | undefined {
  const marks = camera.zoom < MARK_ZOOM;
  for (let index = layout.nodes.length - 1; index >= 0; index--) {
    const node = layout.nodes[index]!;
    const rect = marks ? markRect(node, camera) : boxRect(node, camera);
    if (contains(rect, point)) return node;
  }
  return undefined;
}
