/**
 * The map model, independent of where it is read from (see #4).
 *
 * A source produces a `MapGraph`; everything downstream — layout, render, keys —
 * works on this shape alone and never asks which tracker it came from.
 */

import type { Ticket } from "./layout.ts";

export interface MapGraph {
  /** `<map issue>`'s id, `gh:<number>`. */
  id: string;
  title: string;
  url?: string;
  tickets: Ticket[];
  /** Anything the source could not make sense of, shown on the frame. */
  warnings: string[];
}

/**
 * A ticket warning as the frame reads it: a map card's warnings are statements about the
 * map itself and stay bare, while a ticket's own warnings keep their ticket-id prefix.
 */
export function ticketWarning(ticket: Ticket, warning: string): string {
  return ticket.type === "map" ? warning : `${ticket.id}: ${warning}`;
}
