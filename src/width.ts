/**
 * Terminal display width: how many columns a monospace terminal gives text.
 *
 * Text is measured per grapheme cluster by the runtime's terminal string-width facility
 * (`Bun.stringWidth`), so the map agrees with the terminal about wide East Asian text,
 * emoji clusters, combining marks and ambiguous-width symbols such as `©` (one column)
 * against `⚠️` (two). The grid uses this to wrap, clip and place glyphs so a box border
 * stays on its column whatever the title says.
 */

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Terminal control characters that must never reach cells, rows or the host:
 *  C0 controls, DEL, C1 controls and bidi embedding/override/isolate controls. */
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** Drops terminal control characters from external text; normal Unicode is untouched. */
export function cleanText(value: string): string {
  return value.replace(CONTROL, "");
}

/** Splits text into grapheme clusters, the units a terminal paints as one glyph. */
export function graphemes(value: string): string[] {
  const clusters: string[] = [];
  for (const part of segmenter.segment(cleanText(value))) clusters.push(part.segment);
  return clusters;
}

/**
 * Columns one grapheme cluster occupies: 0 for combining marks and other zero-width
 * code points, 2 for East Asian wide/fullwidth characters and emoji clusters
 * (including ZWJ sequences, flags and keycaps), otherwise 1.
 */
export function clusterWidth(cluster: string): number {
  if (!cluster) return 0;
  return Bun.stringWidth(cluster);
}

/** Terminal columns a string occupies, measured cluster by cluster. */
export function displayWidth(value: string): number {
  let width = 0;
  for (const cluster of graphemes(value)) width += clusterWidth(cluster);
  return width;
}
