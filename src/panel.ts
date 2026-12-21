/**
 * Pure panel state: how one refresh result changes the snapshot, and where a freshly
 * opened panel starts its selection. Kept out of the plugin entry point so checks can
 * import it without Solid or terminal state.
 */

import { frontierOf, type Ticket } from "./layout.ts";
import type { MapGraph } from "./map.ts";

/** What the panel last loaded, with any error from the most recent refresh. */
export interface Snapshot {
  graph?: MapGraph;
  error?: string;
}

/** One refresh outcome: the loaded graph, or the failure message. */
export type RefreshResult = { graph: MapGraph } | { error: string };

/**
 * Applies one refresh outcome. A success replaces the map and clears the previous error;
 * a failure keeps the last successfully loaded map on screen beside the error.
 */
export function nextSnapshot(previous: Snapshot, result: RefreshResult): Snapshot {
  if ("graph" in result) return { graph: result.graph };
  return { graph: previous.graph, error: result.error };
}

/**
 * The ticket a freshly opened panel selects: the first frontier ticket, or the first
 * ticket when nothing is ready. Reopening discards the previous visit's choice even when
 * that ticket still exists in the new map: `previous` is the reset transition's input,
 * and the frontier is returned in its place.
 */
export function openPanelSelection(previous: string | undefined, tickets: Ticket[]): string | undefined {
  void previous;
  return [...frontierOf(tickets)][0] ?? tickets[0]?.id;
}
