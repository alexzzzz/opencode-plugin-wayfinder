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
  destination: string;
  notes: string;
  /** One gist line per closed ticket, from "Decisions so far". */
  decisions: string[];
  /** The fog: in-scope questions not sharp enough to be tickets yet. */
  fog: string[];
  outOfScope: string[];
  url?: string;
  tickets: Ticket[];
  /** Anything the source could not make sense of, shown on the frame. */
  warnings: string[];
}

/** Splits a map body into its `## Section` parts. Unknown sections are ignored. */
export function parseSections(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  let current = "";
  let buffer: string[] = [];
  const flush = () => {
    if (current) sections.set(current, buffer.join("\n").trim());
    buffer = [];
  };
  for (const line of body.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flush();
      current = heading[1].toLowerCase();
      continue;
    }
    if (current) buffer.push(line);
  }
  flush();
  return sections;
}

/** Bullet lines of a section, with HTML comments and blanks dropped. */
export function bullets(section: string | undefined): string[] {
  if (!section) return [];
  return section
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- ") || line.startsWith("* "))
    .map((line) => line.slice(2).trim())
    .filter((line) => line.length > 0 && !line.startsWith("<!--"));
}

/**
 * A ticket warning as the frame reads it: a map card's warnings are statements about the
 * map itself and stay bare, while a ticket's own warnings keep their ticket-id prefix.
 */
export function ticketWarning(ticket: Ticket, warning: string): string {
  return ticket.type === "map" ? warning : `${ticket.id}: ${warning}`;
}
