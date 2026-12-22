/**
 * Terminal display width: how many columns a monospace terminal gives text.
 *
 * The implementation is shared with the Desktop map layout under `gui/core/width.ts`.
 * In Bun it measures per grapheme cluster with the runtime's terminal string-width
 * facility (`Bun.stringWidth`), so the map agrees with the terminal about wide East Asian
 * text, emoji clusters, combining marks and ambiguous-width symbols such as `©` (one
 * column) against `⚠️` (two). The grid uses this to wrap, clip and place glyphs so a box
 * border stays on its column whatever the title says.
 */

export { cleanText } from "../gui/core/text.ts";
export { clusterWidth, displayWidth, graphemes, wrapText } from "../gui/core/width.ts";
