/**
 * Wide characters are measured in terminal columns, not code units.
 *
 * A CJK ideograph or an emoji takes two cells and a combining mark takes none, so a
 * title like "地图布局" is sixteen columns wide even though it is four characters. The
 * frame keeps one column per cell and stores a continuation cell for the second half
 * of a wide glyph, so box borders stay on their rectangle's columns, no painted row is
 * wider than its panel, and the body still carries every title cluster whole.
 */

import { clip, wrap } from "../src/grid.ts";
import { leakedControls } from "./controls.ts";
import { paintMap } from "../src/render.ts";
import { paintCells } from "../src/paint.ts";
import { clusterWidth, displayWidth, graphemes } from "../src/width.ts";
import type { Ticket } from "../src/layout.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const FAMILY = "👨‍👩‍👧‍👦";
const COMBINING = "e\u0301";
const FLAG = "🇨🇳";

// The pure width helper: wide East Asian characters and emoji take two columns,
// combining marks take zero and stay attached to their base, narrow text takes one.
check("ASCII takes one column per character", displayWidth("abc") === 3);
check("CJK ideographs take two columns each", displayWidth("地图布局") === 8 && displayWidth("日本語") === 6);
check("emoji take two columns", displayWidth("🚀") === 2 && displayWidth(FAMILY) === 2);
check(
  "combining marks take no column and stay attached to their base",
  displayWidth(COMBINING) === 1 && graphemes(COMBINING).length === 1 && graphemes(COMBINING)[0] === COMBINING && clusterWidth(COMBINING) === 1,
);
check("mixed text sums display columns", displayWidth(`a中b🚀${COMBINING}`) === 7);
check(
  "ambiguous-width and presentation symbols use the runtime terminal width",
  displayWidth("©") === 1 && displayWidth("©™⚠☀↔☺") === 6 && displayWidth("⚠️") === 2 && displayWidth("⚠\uFE0E") === 1,
);

// Clipping and wrapping measure display columns and never split a cluster.
const clippedCjk = clip("中文字符", 5);
check(
  `clip measures display columns and keeps clusters whole (got "${clippedCjk}")`,
  clippedCjk === "中文…" && displayWidth(clippedCjk) <= 5,
);
const clippedEmoji = clip("😀😀😀", 3);
check(
  `clip counts an emoji as two columns (got "${clippedEmoji}")`,
  clippedEmoji === "😀…" && displayWidth(clippedEmoji) <= 3 && graphemes(clippedEmoji).every((cluster) => cluster === "😀" || cluster === "…"),
);
const clippedCombining = clip(`${COMBINING}${COMBINING}${COMBINING}`, 2);
check(
  `clip keeps a combining mark on its base (got "${clippedCombining}")`,
  clippedCombining === `${COMBINING}…` && graphemes(clippedCombining)[0] === COMBINING,
);
check("clip keeps ASCII output unchanged", clip("abcdef", 3) === "ab…" && clip("abc", 3) === "abc");

const cjkLines = wrap("中文字符", 4);
check(
  `wrap breaks a long CJK word between whole clusters (got ${JSON.stringify(cjkLines)})`,
  cjkLines.length === 2 &&
    cjkLines.every((line) => displayWidth(line) <= 4 && graphemes(line).every((cluster) => clusterWidth(cluster) === 2)) &&
    cjkLines.join("") === "中文字符",
);
const familyLines = wrap(FAMILY.repeat(3), 2);
check(
  `wrap never splits ZWJ emoji (got ${JSON.stringify(familyLines)})`,
  familyLines.length === 3 && familyLines.every((line) => line === FAMILY && displayWidth(line) === 2),
);
const combiningLines = wrap(COMBINING.repeat(3), 1);
check(
  `wrap never separates a combining mark from its base (got ${JSON.stringify(combiningLines)})`,
  combiningLines.length === 3 &&
    combiningLines.every((line) => line === COMBINING && graphemes(line).length === 1) &&
    combiningLines.join("") === COMBINING.repeat(3),
);
check(
  "wrap keeps ASCII output unchanged",
  JSON.stringify(wrap("one two three", 8)) === JSON.stringify(["one two", "three"]) &&
    JSON.stringify(wrap("A name long enough", 8)) === JSON.stringify(["A name", "long", "enough"]),
);

// A map carrying an all-CJK title, an emoji title, a ZWJ emoji and a combining mark.
const mapTitle = "宽字符地图 🚀";
const tickets: Ticket[] = [
  { id: "gh:1", title: "地图布局与宽度", type: "grilling", status: "open", blockedBy: [] },
  { id: "gh:2", title: "日本語のタイトル", type: "task", status: "open", blockedBy: ["gh:1"] },
  { id: "gh:3", title: "🚀 Launch the rocket", type: "prototype", status: "open", blockedBy: ["gh:1"] },
  { id: "gh:4", title: "Fix 🐛 bug in 📐 layout", type: "task", status: "open", blockedBy: ["gh:2"] },
  { id: "gh:5", title: `Family ${FAMILY} and cafe${COMBINING} ${FLAG}`, type: "research", status: "open", blockedBy: ["gh:3"] },
];
const sourceWarnings = ["宽字符警告 ⚠️ 这是一条很长的警告，用来检查截断和面板宽度对齐是否正确"];
const root: Ticket = {
  id: "gh:100",
  title: mapTitle,
  type: "map",
  status: "open",
  blockedBy: [],
};
const graph = [root, ...tickets];
const titleOf = new Map(graph.map((ticket) => [ticket.id, ticket.title]));

const views = [
  { width: 240, height: 60, title: mapTitle, selected: "gh:1", zoom: 2, warnings: sourceWarnings },
  { width: 160, height: 50, title: mapTitle, selected: "gh:4", zoom: 1, warnings: sourceWarnings },
  {
    width: 80,
    height: 30,
    title: "超长标题 🚀 用于截断的宽字符文本 中文标题测试 再来一段更长的中文标题用于截断",
    selected: "gh:1",
    zoom: 1.5,
    warnings: sourceWarnings,
  },
] as const;

const rowProblems: string[] = [];
const cellProblems: string[] = [];
const cornerProblems: string[] = [];
const bodyProblems: string[] = [];
let checkedBoxes = 0;

const inRect = (x: number, y: number, rect: { x: number; y: number; width: number; height: number }) =>
  x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
const overlaps = (
  box: { x: number; y: number; w: number; h: number },
  rect: { x: number; y: number; width: number; height: number },
) => box.x < rect.x + rect.width && box.x + box.w > rect.x && box.y < rect.y + rect.height && box.y + box.h > rect.y;
const strip = (value: string) => value.replace(/\s+/gu, "");
const BORDER = /[│║├╟┤╢]/;

for (const view of views) {
  const label = `${view.width}x${view.height}@${view.zoom}`;
  const painted = paintMap(graph, view);
  const cells = painted.cells;
  const card = painted.legend;

  // Every painted row stays within the panel's terminal columns.
  for (let y = 0; y < view.height; y++) {
    const row = painted.rows[y] ?? "";
    if (displayWidth(row) > view.width) {
      rowProblems.push(`${label} row ${y} is ${displayWidth(row)} columns`);
    }
  }

  // The grid stays one column per cell: a wide glyph owns its cell and the next cell
  // is its empty continuation; no cluster is split or left without its base.
  if (cells.length !== view.height) cellProblems.push(`${label} has ${cells.length} cell rows`);
  for (let y = 0; y < cells.length; y++) {
    if (cells[y]!.length !== view.width) {
      cellProblems.push(`${label} row ${y} has ${cells[y]!.length} cells`);
      continue;
    }
    for (let x = 0; x < view.width; x++) {
      const cell = cells[y]![x]!;
      if (cell === "") {
        if (x === 0 || clusterWidth(cells[y]![x - 1]!) !== 2) {
          cellProblems.push(`${label} ${x},${y} orphan continuation`);
        }
        continue;
      }
      const clusters = graphemes(cell);
      if (clusters.length !== 1) {
        cellProblems.push(`${label} ${x},${y} cell "${cell}" holds ${clusters.length} clusters`);
        continue;
      }
      const width = clusterWidth(cell);
      if (width === 0) {
        cellProblems.push(`${label} ${x},${y} zero-width cell holds "${cell}"`);
      } else if (width === 2) {
        if (x + 1 >= view.width || cells[y]![x + 1] !== "") {
          cellProblems.push(`${label} ${x},${y} wide cell "${cell}" has no continuation cell`);
        }
      }
    }
  }

  // The warning row is a clipped text line too.
  if (painted.options.warnings.length) {
    const warningRow = painted.rows[view.height - 2] ?? "";
    if (!warningRow.trimStart().startsWith("!")) {
      rowProblems.push(`${label} warning row is missing (got "${warningRow}")`);
    }
    if (displayWidth(warningRow) > view.width) {
      rowProblems.push(`${label} warning row is ${displayWidth(warningRow)} columns`);
    }
  }

  // Every whole, uncovered box: corners at the rectangle's terminal columns, borders
  // aligned on those columns, and the body carrying the whole title cluster for cluster.
  for (const hit of painted.hits) {
    if (hit.x < 0 || hit.y < 0 || hit.x + hit.w > view.width || hit.y + hit.h > view.height - 2) continue;
    if (card && overlaps(hit, card)) continue;
    checkedBoxes++;

    const cellAt = (x: number, y: number) => cells[y]?.[x] ?? " ";
    const tl = cellAt(hit.x, hit.y);
    const tr = cellAt(hit.x + hit.w - 1, hit.y);
    const bl = cellAt(hit.x, hit.y + hit.h - 1);
    const br = cellAt(hit.x + hit.w - 1, hit.y + hit.h - 1);
    if (!"┌╔".includes(tl) || !"┐╗".includes(tr) || !"└╚".includes(bl) || !"┘╝".includes(br)) {
      cornerProblems.push(`${label} ${hit.id} corners "${tl}${tr}${bl}${br}" at ${hit.x},${hit.y}`);
    }
    for (let y = hit.y + 1; y < hit.y + hit.h - 1; y++) {
      const left = cellAt(hit.x, y);
      const right = cellAt(hit.x + hit.w - 1, y);
      if (!BORDER.test(left)) cornerProblems.push(`${label} ${hit.id} left border "${left}" at ${hit.x},${y}`);
      if (!BORDER.test(right)) cornerProblems.push(`${label} ${hit.id} right border "${right}" at ${hit.x + hit.w - 1},${y}`);
    }

    const lines: string[] = [];
    const bodyCells: string[] = [];
    for (let y = hit.y + 1; y < hit.y + hit.h - 1; y++) {
      let line = "";
      for (let x = hit.x + 1; x < hit.x + hit.w - 1; x++) {
        const hidden = card !== undefined && inRect(x, y, card);
        const cell = hidden ? " " : cellAt(x, y);
        line += cell;
        if (cell.trim() !== "") bodyCells.push(cell);
      }
      lines.push(line.trim());
    }
    const title = titleOf.get(hit.id)!;
    if (strip(lines.join("")) !== strip(title)) {
      bodyProblems.push(`${label} ${hit.id} body "${lines.join("|")}" does not hold "${title}"`);
    }
    const missing = graphemes(title).filter((cluster) => strip(cluster) !== "" && !bodyCells.includes(cluster));
    if (missing.length) {
      bodyProblems.push(`${label} ${hit.id} body lost clusters ${missing.join(" ")}`);
    }
  }
}

// The generous panel shows every ticket whole, so the all-CJK box and the emoji boxes
// are all read there, and the CJK box sits inside the panel with its right border on
// the rectangle's last column.
const generousView = views[0];
const generous = paintMap(graph, generousView);
const cjkHit = generous.hits.find((hit) => hit.id === "gh:1")!;
check(
  `the all-CJK box stays inside the panel (${cjkHit.x}+${cjkHit.w} <= ${generousView.width})`,
  cjkHit.x >= 0 && cjkHit.x + cjkHit.w <= generousView.width && cjkHit.y >= 0 && cjkHit.y + cjkHit.h <= generousView.height - 2,
);
const cjkRight = generous.cells[cjkHit.y + 1]?.[cjkHit.x + cjkHit.w - 1] ?? "";
check(
  `the all-CJK box's right border is aligned at its rectangle column (got "${cjkRight}")`,
  BORDER.test(cjkRight),
);
check(
  `the generous panel reads every ticket's box (${checkedBoxes} boxes across all views)`,
  generous.hits.every((hit) => hit.x >= 0 && hit.x + hit.w <= generousView.width && hit.y >= 0 && hit.y + hit.h <= generousView.height) &&
    checkedBoxes >= generous.hits.length,
);

// The average-name box width counts display columns: a wide title as long as an ASCII
// title of the same display width gets the same box, and an average wide name still fits
// in two body lines instead of forcing the box taller.
const wideAverage = "地".repeat(30);
const wideAverageWidth = displayWidth(wideAverage);
const widthOptions = { width: 120, height: 20, title: "width check", selected: "t1", zoom: 1 };
const wideBox = paintMap(
  [{ id: "t1", title: wideAverage, type: "task", status: "open", blockedBy: [] }],
  widthOptions,
).hits[0]!;
const asciiBox = paintMap(
  [{ id: "t1", title: "a".repeat(wideAverageWidth), type: "task", status: "open", blockedBy: [] }],
  widthOptions,
).hits[0]!;
check(
  `a wide average name sizes its box by display columns (${wideBox.w} wide vs ${asciiBox.w} ASCII, ${wideBox.h} rows)`,
  wideAverageWidth === 60 && wideBox.w === asciiBox.w && wideBox.h <= 4 && asciiBox.h <= 4,
);

// A run of CJK characters wraps by display width and grows its box taller instead of
// spilling past its border or into its neighbour.
const cjkRun = "日本語のタイトルです";
const cjkWrapped = paintMap(
  [{ id: "t1", title: cjkRun, type: "task", status: "open", blockedBy: [] }],
  { width: 60, height: 20, title: "cjk wrap", selected: "t1", zoom: 1 },
);
const cjkBox = cjkWrapped.hits[0]!;
const cjkBodyLines = Array.from({ length: cjkBox.h - 2 }, (_, index) =>
  (cjkWrapped.cells[cjkBox.y + 1 + index] ?? []).slice(cjkBox.x + 1, cjkBox.x + cjkBox.w - 1).join("").trim(),
).filter(Boolean);
check(
  `a run of CJK characters wraps whole inside a taller box (${cjkBox.h} rows: ${cjkBodyLines.join(" | ")})`,
  cjkBox.h > 3 &&
    cjkBodyLines.length > 1 &&
    cjkBodyLines.every((line) => displayWidth(line) <= cjkBox.w - 4) &&
    strip(cjkBodyLines.join("")) === strip(cjkRun) &&
    /[└╚]/.test(cjkWrapped.cells[cjkBox.y + cjkBox.h - 1]?.[cjkBox.x] ?? ""),
);

// Painted text never carries a replacement character or a lone surrogate.
const loneSurrogates: string[] = [];
for (const view of views) {
  const painted = paintMap(graph, view);
  for (let y = 0; y < painted.rows.length; y++) {
    const row = painted.rows[y] ?? "";
    if (row.includes("\uFFFD") || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(row)) {
      loneSurrogates.push(`${view.width}x${view.height}@${view.zoom} row ${y}`);
    }
  }
}
check(`no painted row holds a lone surrogate or replacement character (${loneSurrogates.slice(0, 3).join("; ") || "clean"})`, loneSurrogates.length === 0);

const narrow = paintMap(graph, views[2]);
check(
  `a long wide header title is clipped with an ellipsis inside the panel (got "${narrow.rows[0]?.trim()}")`,
  (narrow.rows[0] ?? "").includes("…") && displayWidth(narrow.rows[0] ?? "") <= views[2].width,
);
const narrowWarning = narrow.rows[views[2].height - 2] ?? "";
check(
  `a long wide warning is clipped with an ellipsis inside the panel (got "${narrowWarning.trim()}")`,
  narrowWarning.includes("…") && displayWidth(narrowWarning) <= views[2].width,
);

check(`every painted row fits its panel's display width (${rowProblems.slice(0, 3).join("; ") || "all fit"})`, rowProblems.length === 0);
check(`the cell grid is one column per cell with wide continuations (${cellProblems.slice(0, 3).join("; ") || "clean"})`, cellProblems.length === 0);
check(`box corners and borders sit at the painted rectangle's terminal columns (${cornerProblems.slice(0, 3).join("; ") || "aligned"})`, cornerProblems.length === 0);
check(`every box body holds its whole title, clusters included (${bodyProblems.slice(0, 3).join("; ") || "whole"})`, bodyProblems.length === 0);

// The panel writes the cell grid to the host through the shared paint seam. A fake host
// lays out a whole cluster at its cell and reserves the continuation cell of a wide
// glyph: continuation cells must not be emitted as spaces, multi-codepoint clusters must
// reach the host whole, every cell keeps its own colours, and no row exceeds the panel.
interface HostCell {
  ch: string;
  fg: string;
  bg: string;
}

class FakeHost {
  readonly cells: HostCell[][];
  readonly drawn: string[] = [];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.cells = Array.from({ length: height }, () =>
      Array.from({ length: width }, () => ({ ch: " ", fg: "", bg: "" })),
    );
  }

  drawText(text: string, x: number, y: number, fg: string, bg: string) {
    this.drawn.push(text);
    const row = this.cells[y];
    if (!row || x < 0 || x >= this.width) return;
    const span = displayWidth(text);
    if (span === 2 && x + 1 < this.width) row[x + 1] = { ch: "", fg, bg };
    row[x] = { ch: text, fg, bg };
  }

  rows(): string[] {
    return this.cells.map((row) => row.map((cell) => cell.ch).join(""));
  }
}

const hostRowProblems: string[] = [];
const hostContinuationProblems: string[] = [];
const hostClusterProblems: string[] = [];
const hostColorProblems: string[] = [];
for (const view of [views[0], views[2]]) {
  const label = `${view.width}x${view.height}@${view.zoom}`;
  const painted = paintMap(graph, view);
  const host = new FakeHost(view.width, view.height);
  const cells = painted.cells.map((row, y) =>
    row.map((ch, x) => {
      const role = painted.roles[y]![x]!;
      return { ch, fg: role, bg: `bg:${role}` };
    }),
  );
  paintCells(cells, host, 0, 0);
  const hostRows = host.rows();
  const hostText = hostRows.join("\n");

  for (let y = 0; y < view.height; y++) {
    const expected = painted.cells[y]!.join("");
    if (hostRows[y] !== expected) {
      hostRowProblems.push(`${label} row ${y} host "${hostRows[y]}" does not match the painting "${expected}"`);
    }
    if (displayWidth(hostRows[y] ?? "") > view.width) {
      hostRowProblems.push(`${label} row ${y} is ${displayWidth(hostRows[y] ?? "")} columns`);
    }
  }

  const clusters = new Set<string>();
  for (let y = 0; y < view.height; y++) {
    for (let x = 0; x < view.width; x++) {
      const expected = cells[y]![x]!;
      const got = host.cells[y]![x]!;
      if (expected.ch === "") {
        if (got.ch !== "") hostContinuationProblems.push(`${label} ${x},${y} emitted "${got.ch}" in a continuation cell`);
      } else {
        if (graphemes(expected.ch).length > 1) clusters.add(expected.ch);
        if (got.ch !== expected.ch) {
          hostClusterProblems.push(`${label} ${x},${y} host got "${got.ch}" for cell "${expected.ch}"`);
        }
      }
      if (got.fg !== expected.fg || got.bg !== expected.bg) {
        hostColorProblems.push(`${label} ${x},${y} host colours ${got.fg}/${got.bg} != ${expected.fg}/${expected.bg}`);
      }
    }
  }
  for (const cluster of clusters) {
    if (!hostText.includes(cluster)) hostClusterProblems.push(`${label} host output lost cluster "${cluster}"`);
  }
  if (view === views[0]) {
    for (const expected of [mapTitle, FAMILY, COMBINING, FLAG]) {
      if (!hostText.includes(expected)) hostClusterProblems.push(`${label} host output lost "${expected}"`);
    }
  }
}

check(`the panel paint seam keeps every host row within the panel width (${hostRowProblems.slice(0, 3).join("; ") || "all fit"})`, hostRowProblems.length === 0);
check(`the panel paint seam never emits a continuation cell (${hostContinuationProblems.slice(0, 3).join("; ") || "clean"})`, hostContinuationProblems.length === 0);
check(`the panel paint seam emits multi-codepoint clusters whole (${hostClusterProblems.slice(0, 3).join("; ") || "whole"})`, hostClusterProblems.length === 0);
check(`the panel paint seam preserves each cell's colours and role (${hostColorProblems.slice(0, 3).join("; ") || "preserved"})`, hostColorProblems.length === 0);

// Issue text carrying terminal control characters is cleaned at the frame boundary:
// none of the dropped fixture characters reaches a painted cell, row or host paint call,
// the frame, box borders, widths and line layout match literal cleaned fixtures, and
// ordinary wide, joined, variation-selector and combining clusters stay whole beside them.
const dirtyMapTitle = `地图 \x1b[31mMap\x07\n\t\u202Eover\u2066ride\u2069 🚀`;
const dirtyTitle = `\x1b[2J中文字符 🚀\x07\n\t\u202E ${FAMILY} cafe${COMBINING} ⚠️\u007F\u0085`;
const dirtyAssignee = `al\x1b[0mex\x07\n\t\u202Ezz`;
const cleanMapTitle = "地图 [31mMapoverride 🚀";
const cleanTitle = `[2J中文字符 🚀 ${FAMILY} cafe${COMBINING} ⚠️`;
const cleanAssignee = "al[0mexzz";
const dirtyMap: Ticket[] = [
  { id: "gh:100", title: dirtyMapTitle, type: "map", status: "open", blockedBy: [] },
  { id: "gh:901", title: dirtyTitle, type: "task", status: "open", assignee: dirtyAssignee, blockedBy: [] },
  { id: "gh:902", title: "Plain follow-up", type: "task", status: "open", blockedBy: ["gh:901"] },
];
const cleanMap: Ticket[] = [
  { id: "gh:100", title: cleanMapTitle, type: "map", status: "open", blockedBy: [] },
  { id: "gh:901", title: cleanTitle, type: "task", status: "open", assignee: cleanAssignee, blockedBy: [] },
  { id: "gh:902", title: "Plain follow-up", type: "task", status: "open", blockedBy: ["gh:901"] },
];
const dirtyView = { width: 160, height: 40, title: dirtyMapTitle, selected: "gh:901", zoom: 1 };
const cleanView = { ...dirtyView, title: cleanMapTitle };
const dirtyPainting = paintMap(dirtyMap, dirtyView);
const cleanPainting = paintMap(cleanMap, cleanView);
const dirtyCellHits: string[] = [];
for (let y = 0; y < dirtyPainting.cells.length; y++) {
  for (let x = 0; x < dirtyPainting.cells[y]!.length; x++) {
    const cell = dirtyPainting.cells[y]![x]!;
    if (leakedControls(cell).length > 0) dirtyCellHits.push(`${x},${y} "${cell}"`);
  }
}
const dirtyRowHits = dirtyPainting.rows.flatMap((row, y) => (leakedControls(row).length > 0 ? [`${y}`] : []));
const dirtyHost = new FakeHost(dirtyView.width, dirtyView.height);
const dirtyHostCells = dirtyPainting.cells.map((row, y) =>
  row.map((ch, x) => {
    const role = dirtyPainting.roles[y]![x]!;
    return { ch, fg: role, bg: `bg:${role}` };
  }),
);
paintCells(dirtyHostCells, dirtyHost, 0, 0);
const dirtyHostHits = dirtyHost.drawn.filter((text) => leakedControls(text).length > 0);
const dirtyRendered = dirtyPainting.rows.join("\n");
check(
  `dropped fixture characters never reach painted cells, rows or host paint calls (cells ${dirtyCellHits.slice(0, 3).join("; ") || "clean"}, rows ${dirtyRowHits.join(",") || "clean"}, host ${dirtyHostHits.slice(0, 3).join("; ") || "clean"})`,
  dirtyCellHits.length === 0 &&
    dirtyRowHits.length === 0 &&
    dirtyHostHits.length === 0 &&
    dirtyPainting.rows.every((row) => leakedControls(row).length === 0) &&
    dirtyHost.rows().every((row) => leakedControls(row).length === 0),
);
check(
  "the box frame, borders, widths and line layout stay intact with control characters in issue text",
  JSON.stringify(dirtyPainting.rows) === JSON.stringify(cleanPainting.rows) &&
    JSON.stringify(dirtyPainting.cells) === JSON.stringify(cleanPainting.cells) &&
    JSON.stringify(dirtyPainting.hits) === JSON.stringify(cleanPainting.hits),
);
check(
  `ordinary Unicode beside the cleaned text renders whole (got "${dirtyRendered.split("\n").slice(0, 6).join(" / ")}")`,
  dirtyRendered.includes("中文字符") &&
    dirtyRendered.includes("🚀") &&
    dirtyRendered.includes(FAMILY) &&
    dirtyRendered.includes(`cafe${COMBINING}`) &&
    dirtyRendered.includes("⚠️") &&
    dirtyRendered.includes("@al[0mexzz") &&
    dirtyHost.rows().join("\n").includes(FAMILY) &&
    dirtyHost.rows().join("\n").includes(`cafe${COMBINING}`),
);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
