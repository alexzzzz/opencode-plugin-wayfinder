import type { Painting } from "../src/render.ts";

/**
 * The frame a map check should read. The legend card is chrome drawn on top of the map,
 * so its cells are cut out here: a ticket under the card is off the visible map, exactly
 * like one that runs past the panel edge, and not a ticket whose name was shortened.
 *
 * A check passes the painting it drew with, so the rows and the geometry it asserts on
 * come from one layout pass: a second `paintMap` call could read a frame that was never
 * drawn beside the one that was.
 */
export function mapFrame(painting: Painting): string {
  const card = painting.legend;
  const rows = painting.cells.map((row) => [...row]);
  if (card) {
    for (let y = card.y; y < card.y + card.height; y++) {
      for (let x = card.x; x < card.x + card.width; x++) {
        if (rows[y]?.[x] !== undefined) rows[y]![x] = " ";
      }
    }
  }
  return rows.map((row) => row.join("").replace(/\s+$/, "")).join("\n");
}
