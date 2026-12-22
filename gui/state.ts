/**
 * Per-directory state of the desktop map panel. Plain data so every transition can be
 * checked without the host: the GUI's memory of what it loaded, what the human picked,
 * and where the camera is.
 */

import { clampCamera, revealCamera, type Camera, type Viewport } from "./core/camera.ts";
import { collectWarnings, defaultSelection, layoutMap, type MapLayout } from "./core/map-layout.ts";
import type { MapGraph } from "./core/model.ts";
import { REFRESH_MS } from "./core/refresh.ts";

export interface MapState {
  directory: string;
  graph?: MapGraph;
  layout?: MapLayout;
  /** Combined source and layout warnings for the header banner. */
  warnings: string[];
  /** A failed refresh. The last loaded map stays on screen. */
  error?: string;
  loading: boolean;
  loadedAt?: number;
  /** The rooted camera; undefined until the first layout arrives. */
  camera?: Camera;
  /** The last stage size in logical points. */
  viewport?: Viewport;
  selected?: string;
  hovered?: string;
  /** True once the human picked or cleared a ticket; refreshes leave the choice alone. */
  picked: boolean;
  /** The camera was placed for the current layout; a resize keeps the view. */
  placed: boolean;
}

export const HEADER_H = 54;
export const BANNER_H = 30;
export const DETAIL_H = 46;
export const LEGEND_H = 32;

export function createState(directory: string): MapState {
  return {
    directory,
    warnings: [],
    loading: false,
    picked: false,
    placed: false,
  };
}

export interface PanelSizes {
  header: number;
  banner: number;
  detail: number;
  legend: number;
  stage: Viewport;
  compact: boolean;
  narrow: boolean;
}

/** The fixed chrome heights and the stage the map actually gets, from the panel size. */
export function panelSizes(width: number, height: number, state: MapState): PanelSizes {
  const hasMap = Boolean(state.layout);
  const banner = hasMap && (Boolean(state.error) || state.warnings.length > 0) ? BANNER_H : 0;
  const detail = hasMap ? DETAIL_H : 0;
  const legend = hasMap ? LEGEND_H : 0;
  const stageHeight = Math.max(80, height - HEADER_H - banner - detail - legend);
  const stageWidth = Math.max(80, width);
  return {
    header: HEADER_H,
    banner,
    detail,
    legend,
    stage: { width: stageWidth, height: stageHeight },
    compact: width < 560,
    narrow: width < 420,
  };
}

/** Applies a freshly loaded graph; keeps a human's choice when that ticket still exists. */
export function applyGraph(state: MapState, graph: MapGraph): MapState {
  const layout = layoutMap(graph);
  const warnings = collectWarnings(graph, layout.warnings);
  let selected = state.selected;
  let picked = state.picked;
  // Only a selection that vanished is reset; a human who cleared it keeps it clear.
  if (state.selected !== undefined && !layout.byId.has(state.selected)) {
    picked = false;
    selected = undefined;
  }
  if (!picked) selected = defaultSelection(layout);
  const selectionChanged = selected !== state.selected;
  let hovered = state.hovered && layout.byId.has(state.hovered) ? state.hovered : undefined;
  let camera = state.camera;
  let placed = state.placed;
  if (selectionChanged && camera && state.viewport && selected) {
    const node = layout.byId.get(selected);
    if (node) {
      // A refresh can move the default selection or the columns under an old selection.
      // Reveal the new selection without changing zoom; an already visible selection
      // leaves the user's pan untouched.
      const revealed = revealCamera(clampCamera(camera, layout.bounds, state.viewport), node, layout.bounds, state.viewport);
      if (revealed.x !== camera.x || revealed.y !== camera.y || revealed.zoom !== camera.zoom) {
        hovered = undefined;
        placed = true;
      }
      camera = revealed;
    }
  }
  return {
    ...state,
    graph,
    layout,
    warnings,
    error: undefined,
    loading: false,
    loadedAt: Date.now(),
    selected,
    hovered,
    picked,
    camera,
    placed,
  };
}

export function applyError(state: MapState, error: string): MapState {
  return {
    ...state,
    error,
    loading: false,
  };
}

export function beginLoad(state: MapState): MapState {
  return { ...state, loading: true };
}

export function selectTicket(state: MapState, id: string | undefined): MapState {
  return { ...state, selected: id, picked: true };
}

export function clearSelection(state: MapState): MapState {
  return { ...state, selected: undefined, picked: true };
}

/** Moves the camera by a screen delta, records the new view and drops stale hover. */
export function setCamera(state: MapState, camera: Camera): MapState {
  return { ...state, camera, placed: true, hovered: undefined };
}

/** True while a refresh is stale enough that the panel should ask for one on focus. */
export function needsRefresh(state: MapState, now = Date.now()): boolean {
  if (state.loading) return false;
  if (!state.loadedAt) return true;
  return now - state.loadedAt >= REFRESH_MS;
}
