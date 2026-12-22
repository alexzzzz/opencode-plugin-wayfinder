/**
 * Display width shared by the TUI grid and the Desktop map layout.
 *
 * Text is split into grapheme clusters and measured cluster by cluster. In Bun, where the
 * TUI paints, `Bun.stringWidth` gives the terminal's own column width so the map agrees
 * with the terminal about wide East Asian text, emoji clusters and ambiguous symbols.
 * Hosts without Bun (Desktop loads these modules directly) use the compact East Asian and
 * emoji estimate below instead. Keeping one module means both halves wrap and measure the
 * same clusters.
 */

import { cleanText } from "./text.ts";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const MARK = /\p{Mark}/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

/** Splits text into grapheme clusters, the units a reader sees as one glyph. */
export function graphemes(value: string): string[] {
  const clusters: string[] = [];
  for (const part of segmenter.segment(cleanText(value))) clusters.push(part.segment);
  return clusters;
}

function isZeroWidth(cp: number): boolean {
  return (
    cp === 0x200d ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  );
}

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f1e6 && cp <= 0x1f1ff) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** Fallback display width for hosts without Bun's terminal width facility. */
function estimateClusterWidth(cluster: string): number {
  if (!cluster) return 0;
  let width = 0;
  for (const char of cluster) {
    const cp = char.codePointAt(0)!;
    if (cp === 0x20e3) return 2;
    if (isZeroWidth(cp) || MARK.test(char)) continue;
    if (isWide(cp) || PICTOGRAPHIC.test(char)) return 2;
    width += 1;
  }
  return width;
}

type BunRuntime = { stringWidth?: (value: string) => number };

function runtimeClusterWidth(cluster: string): number | undefined {
  const bun = (globalThis as unknown as { Bun?: BunRuntime }).Bun;
  if (!bun || typeof bun.stringWidth !== "function") return undefined;
  const width = bun.stringWidth(cluster);
  return Number.isFinite(width) ? width : undefined;
}

/** Columns one grapheme cluster occupies: 0 combining, 2 wide/emoji, otherwise 1. */
export function clusterWidth(cluster: string): number {
  if (!cluster) return 0;
  return runtimeClusterWidth(cluster) ?? estimateClusterWidth(cluster);
}

/** Display width of text, measuring grapheme clusters and wide glyphs. */
export function displayWidth(value: string): number {
  let width = 0;
  for (const cluster of graphemes(value)) width += clusterWidth(cluster);
  return width;
}

/**
 * Greedy word wrap at a display width, splitting a word that is too wide between whole
 * grapheme clusters. Nothing is dropped except surrounding whitespace; text with no
 * words yields no lines.
 */
export function wrapText(value: string, width: number): string[] {
  if (width <= 0) return [];
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    if (!line) return;
    lines.push(line);
    line = "";
  };
  for (const word of cleanText(value).split(/\s+/)) {
    if (!word) continue;
    const wordWidth = displayWidth(word);
    if (line && displayWidth(line) + 1 + wordWidth > width) flush();
    if (wordWidth > width) {
      let chunk = "";
      let used = 0;
      for (const cluster of graphemes(word)) {
        const widthOfCluster = clusterWidth(cluster);
        if (used > 0 && used + widthOfCluster > width) {
          flush();
          line = chunk;
          chunk = "";
          used = 0;
        }
        chunk += cluster;
        used += widthOfCluster;
      }
      flush();
      line = chunk;
      continue;
    }
    line = line ? `${line} ${word}` : word;
  }
  flush();
  return lines;
}
