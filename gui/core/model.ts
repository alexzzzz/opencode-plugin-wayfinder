/**
 * The map model, shared by the TUI and the desktop GUI.
 *
 * A source produces a `MapGraph`; everything downstream — layout, render, keys —
 * works on this shape alone and never asks which tracker it came from.
 */

export type TicketType = "research" | "prototype" | "grilling" | "task" | "map";

export interface Ticket {
  id: string;
  title: string;
  type: TicketType;
  status: "open" | "closed";
  /**
   * How a closed ticket ended. GitHub's `stateReason` says `NOT_PLANNED` for a ticket
   * closed without the work; a source that cannot tell leaves it out, and the map
   * reads a closed ticket as done.
   */
  outcome?: "completed" | "dropped";
  assignee?: string;
  blockedBy: string[];
  /** Set by the GitHub source. */
  url?: string;
  warnings?: string[];
}

/** A point in layout, world or view space. */
export interface Point {
  x: number;
  y: number;
}

/**
 * What a ticket hangs off. Only blockers block: the map owns every ticket, which is
 * true of all of them and says nothing, so containment is not an edge and does not
 * shape the columns.
 */
export function upstreamOf(ticket: Ticket): string[] {
  return ticket.blockedBy;
}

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

/** A ticket's id as the map writes it: the tracker prefix is noise on a box border. */
export function shortId(id: string): string {
  return id.replace(/^gh:/, "#");
}

/** Open, unblocked, unclaimed: the edge of the known. */
export function frontierOf(tickets: Ticket[]): Set<string> {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const frontier = new Set<string>();
  for (const ticket of tickets) {
    if (ticket.status !== "open" || ticket.assignee) continue;
    if (ticket.type === "map") continue;
    const blocked = ticket.blockedBy.some((id) => byId.get(id)?.status === "open");
    if (!blocked) frontier.add(ticket.id);
  }
  return frontier;
}
