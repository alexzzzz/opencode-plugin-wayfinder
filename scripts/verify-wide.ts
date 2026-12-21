/**
 * Wide characters are measured in terminal columns, not code units.
 *
 * A CJK ideograph or an emoji takes two cells and a combining mark takes none, so a
 * title like "地图布局" is sixteen columns wide even though it is four characters. The
 * frame keeps one column per cell and stores a continuation cell for the second half
 * of a wide glyph, so box borders stay on their rectangle's columns, no painted row is
 * wider than its panel, and the body still carries every title cluster whole.
 */

import { clip, paintMap, wrap } from "../src/render.ts";
import { clusterWidth, displayWidth, graphemes } from "../src/width.ts";
import type { Ticket } from "../src/layout.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const FAMILY = "👨‍👩‍👧‍👦";
const COMBINING = "e\u0301";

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
  { id: "gh:5", title: `Family ${FAMILY} and cafe${COMBINING}`, type: "research", status: "open", blockedBy: ["gh:3"] },
];
const root: Ticket = {
  id: "gh:100",
  title: mapTitle,
  type: "map",
  status: "open",
  blockedBy: [],
  warnings: ["宽字符警告 ⚠️ 这是一条很长的警告，用来检查截断和面板宽度对齐是否正确"],
};
const graph = [root, ...tickets];
const titleOf = new Map(graph.map((ticket) => [ticket.id, ticket.title]));

const views = [
  { width: 240, height: 60, title: mapTitle, selected: "gh:1", zoom: 2 },
  { width: 160, height: 50, title: mapTitle, selected: "gh:4", zoom: 1 },
  {
    width: 80,
    height: 30,
    title: "超长标题 🚀 用于截断的宽字符文本 中文标题测试 再来一段更长的中文标题用于截断",
    selected: "gh:1",
    zoom: 1.5,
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
const BORDER_LEFT = /[│║├╟┤╢]/;
const BORDER_RIGHT = /[│║├╟┤╢]/;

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
  if (painted.layout.warnings.length) {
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
      if (!BORDER_LEFT.test(left)) cornerProblems.push(`${label} ${hit.id} left border "${left}" at ${hit.x},${y}`);
      if (!BORDER_RIGHT.test(right)) cornerProblems.push(`${label} ${hit.id} right border "${right}" at ${hit.x + hit.w - 1},${y}`);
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
  BORDER_RIGHT.test(cjkRight),
);
check(
  `the generous panel reads every ticket's box (${checkedBoxes} boxes across all views)`,
  generous.hits.every((hit) => hit.x >= 0 && hit.x + hit.w <= generousView.width && hit.y >= 0 && hit.y + hit.h <= generousView.height) &&
    checkedBoxes >= generous.hits.length,
);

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

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
