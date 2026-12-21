/**
 * Writing a painted cell grid to the panel host, independent of the host API.
 *
 * A painting's grid has one entry per terminal column: a wide glyph sits in its first
 * cell and the next cell is the empty continuation it reserves. The host paints whole
 * grapheme clusters, so each non-continuation cell is drawn as one cluster at its own
 * column with its own colours; a continuation cell is never written, or the host would
 * emit an extra column after the wide glyph.
 */

export interface PaintCell<Color> {
  readonly ch: string;
  readonly fg: Color;
  readonly bg: Color;
}

export interface PaintSink<Color> {
  /** Draws one whole grapheme cluster at a cell; a wide cluster owns the next column. */
  drawText(text: string, x: number, y: number, fg: Color, bg: Color): void;
}

/** Writes every non-continuation cell of the grid to the sink at the panel origin. */
export function paintCells<Color>(
  cells: readonly (readonly PaintCell<Color>[])[],
  sink: PaintSink<Color>,
  originX = 0,
  originY = 0,
): void {
  for (let row = 0; row < cells.length; row++) {
    const line = cells[row]!;
    for (let column = 0; column < line.length; column++) {
      const cell = line[column]!;
      if (cell.ch === "") continue;
      sink.drawText(cell.ch, originX + column, originY + row, cell.fg, cell.bg);
    }
  }
}
