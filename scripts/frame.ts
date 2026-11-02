import { paintMap, type ViewOptions } from "../src/render.ts";
import type { Ticket } from "../src/layout.ts";

/**
 * The frame a map check should read. The legend card is chrome drawn on top of the map,
 * so its cells are cut out here: a ticket under the card is off the visible map, exactly
 * like one that runs past the panel edge, and not a ticket whose name was shortened.
 */
export function mapFrame(tickets: Ticket[], options: ViewOptions): string {
  const painting = paintMap(tickets, options);
  const card = painting.legend;
  const rows = painting.rows.map((row) => [...row]);
  if (card) {
    for (let y = card.y; y < card.y + card.height; y++) {
      for (let x = card.x; x < card.x + card.width; x++) {
        if (rows[y]?.[x] !== undefined) rows[y]![x] = " ";
      }
    }
  }
  return rows.map((row) => row.join("")).join("\n");
}

/** The cells the legend card covers, for a check that has to skip a box under it. */
export function legendRect(tickets: Ticket[], options: ViewOptions) {
  return paintMap(tickets, options).legend;
}
