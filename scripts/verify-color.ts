/**
 * Checks the colour language without a terminal:
 * - every cell the renderer draws carries a role, and the role matches the meaning
 *   of that cell (state on the frame and the mark, plain chrome on the type word);
 * - a closed ticket goes quiet but keeps a coloured mark, done green and dropped red;
 * - the palette answers every role, including on a theme with a sparse ramp, so no
 *   cell can end up with an undefined colour and vanish.
 */

import type { RGBA } from "@opentui/core";
import { ROLES, type Role } from "../src/grid.ts";
import { paintMap, renderMap } from "../src/render.ts";
import { palette, type ThemeColors } from "../src/palette.ts";
import type { Ticket } from "../src/layout.ts";

const tickets: Ticket[] = [
  { id: "t1", title: "Map source layer", type: "grilling", status: "closed", blockedBy: [] },
  { id: "t2", title: "Graph layout", type: "prototype", status: "open", blockedBy: ["t1"], assignee: "alexzzzz" },
  { id: "t3", title: "Node contents", type: "grilling", status: "open", blockedBy: ["t1"] },
  { id: "t4", title: "Refreshing", type: "task", status: "open", blockedBy: ["t2"] },
  { id: "t5", title: "Vertical slice with a name long enough to need several lines", type: "research", status: "open", blockedBy: ["t2"] },
  { id: "t6", title: "Lost blocker", type: "task", status: "open", blockedBy: ["gone"] },
  { id: "t7", title: "Ready slice", type: "research", status: "open", blockedBy: ["t1"] },
  { id: "t8", title: "Dropped idea", type: "grilling", status: "closed", outcome: "dropped", blockedBy: ["t1"] },
];

const root: Ticket = { id: "m1", title: "colour check", type: "map", status: "open", blockedBy: [] };
const graph = [root, ...tickets];

const options = { width: 180, height: 40, title: "colour check", selected: "t3", zoom: 2 };
const painted = paintMap(graph, options);

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const roleAt = (x: number, y: number): Role | undefined => painted.roles[y]?.[x];
const hits = new Map(painted.hits.map((hit) => [hit.id, hit]));
const boxOf = (id: string) => hits.get(id)!;

// Every probe below reads a cell, so the boxes have to be on the panel at all.
const offPanel = [...hits.values()].filter(
  (box) => box.x < 0 || box.y < 0 || box.x + box.w > options.width || box.y + box.h > options.height,
);
check(`every box sits inside the panel (${offPanel.map((box) => box.id).join(", ") || "all in"})`, offPanel.length === 0);

// The frame of a block is what the map asks you to do; the mark says where the ticket
// stands. Only a selected ticket wears the accent frame, and only a closed one wears a
// mark in a colour its frame does not share.
const corner = (id: string, frame: Role, mark: Role, label: string) => {
  const box = boxOf(id);
  check(`${label}: the frame is ${frame} (got ${roleAt(box.x, box.y)})`, roleAt(box.x, box.y) === frame);
  check(`${label}: the mark is ${mark} (got ${roleAt(box.x + 2, box.y)})`, roleAt(box.x + 2, box.y) === mark);
};
corner("m1", "map", "map", "the map root");
corner("t1", "settled", "done", "a completed ticket");
corner("t8", "settled", "dropped", "a ticket closed without the work");
corner("t2", "claimed", "claimed", "a claimed ticket");
corner("t3", "selected", "ready", "the selected ticket keeps its own mark");
corner("t4", "blocked", "blocked", "a blocked ticket");
corner("t7", "ready", "ready", "a ready ticket");
corner("t6", "ready", "ready", "a ticket whose blocker is unknown (it cannot block)");

// Far out the same reading holds in one cell: a closed ticket is a tick or a cross,
// coloured by how it ended, and an open one keeps its state.
const far = { ...options, zoom: 0.5 };
const farPainted = paintMap(graph, far);
const farHits = new Map(farPainted.hits.map((hit) => [hit.id, hit]));
const farRole = (id: string) => farPainted.roles[farHits.get(id)!.y]?.[farHits.get(id)!.x];
check(`a completed ticket is a green tick far out (got ${farRole("t1")})`, farRole("t1") === "done");
check(`a dropped ticket is a red cross far out (got ${farRole("t8")})`, farRole("t8") === "dropped");
check(`a blocked ticket keeps its colour far out (got ${farRole("t4")})`, farRole("t4") === "blocked");
// Selection is not a state, so it never replaces the mark: the selected glyph keeps its
// own mark and takes the accent on its number instead.
const farNumber = (id: string) => {
  const hit = farHits.get(id)!;
  return farPainted.roles[hit.y]?.[hit.x + 2];
};
check(`a selected glyph keeps its state mark (got ${farRole("t3")})`, farRole("t3") === "ready");
check(`a selected glyph takes the accent on its number (got ${farNumber("t3")})`, farNumber("t3") === "selected");

// The type is a word now, not a colour: only the state spends hue. So the type word,
// the id and the name of a closed ticket all read as chrome, and a closed block's
// frame is as quiet as the wires.
const typeOf = (id: string) => boxOf(id);
/** Where the type word starts on the top border, read from the painted cells. */
const typeColumn = (id: string): number => {
  const box = typeOf(id);
  const type = tickets.find((ticket) => ticket.id === id)!.type;
  const row = painted.cells[box.y] ?? [];
  for (let x = box.x + 2; x + type.length <= box.x + box.w - 1; x++) {
    if (row.slice(x, x + type.length).join("") === type) return x;
  }
  return -1;
};
for (const [id, label] of [["t2", "a prototype"], ["t5", "a research ticket"], ["t4", "a task"]] as const) {
  check(
    `${label}: the type word is plain chrome (got ${roleAt(typeColumn(id), typeOf(id).y)})`,
    roleAt(typeColumn(id), typeOf(id).y) === "chrome",
  );
}
const closedBox = boxOf("t1");
check(
  "a closed ticket keeps its name quiet",
  Array.from({ length: closedBox.h - 2 }, (_, index) => roleAt(closedBox.x + 2, closedBox.y + 1 + index)).every(
    (role) => role === "chrome",
  ),
);
const openBox = boxOf("t4");
check(
  "an open ticket keeps its name plain text",
  Array.from({ length: openBox.h - 2 }, (_, index) => roleAt(openBox.x + 2, openBox.y + 1 + index)).some((role) => role === "text"),
);

// A box is opaque: no edge shows through its inside, and the claim keeps its colour
// on whichever body line it lands.
const inside = boxOf("t2");
const bodyRows = Array.from({ length: inside.h - 2 }, (_, index) => inside.y + 1 + index);
const claimRow = bodyRows.find((row) => (painted.rows[row] ?? "").includes("@alexzzzz"));
const claimColumn = claimRow === undefined ? -1 : (painted.rows[claimRow] ?? "").indexOf("@alexzzzz") - inside.x;
check(
  `the @claim run is claimed-coloured (got ${claimRow === undefined ? "no claim" : roleAt(inside.x + claimColumn, claimRow)})`,
  claimRow !== undefined && claimColumn > 0 && roleAt(inside.x + claimColumn, claimRow) === "claimed",
);
check(
  "the name is body text, not border text",
  bodyRows.some((row) => (painted.rows[row] ?? "").includes("Graph layout")) &&
    painted.roles[inside.y + 1]?.some((role) => role === "text") === true,
);
check(
  "no edge pierces a box",
  Array.from({ length: inside.w - 2 }, (_, i) => roleAt(inside.x + 1 + i, inside.y + 1)).every((role) => role !== "edge"),
);

// A line that ran through a box would leave ┬ ┴ ┼ on its frame, and a reader would
// take that for a connection. A connector that really lands opens the frame instead.
const CROSSING = new Set(["┬", "┴", "┼", "╤", "╧", "╪"]);
const crossings: string[] = [];
const glyphAt = (x: number, y: number) => painted.rows[y]?.[x] ?? " ";
for (const box of hits.values()) {
  for (let column = box.x; column < box.x + box.w; column++) {
    for (const row of [box.y, box.y + box.h - 1]) {
      if (CROSSING.has(glyphAt(column, row))) crossings.push(`${box.id} ${glyphAt(column, row)}@${column},${row}`);
    }
  }
  for (let row = box.y; row < box.y + box.h; row++) {
    for (const column of [box.x, box.x + box.w - 1]) {
      if (CROSSING.has(glyphAt(column, row))) crossings.push(`${box.id} ${glyphAt(column, row)}@${column},${row}`);
    }
  }
}
check(`no line cuts through a box (${crossings.join(", ") || "none"})`, crossings.length === 0);

// Boxes differ in height, so a long edge finds its own free row. Sample a range of
// panels: a crossing must not appear at any size, or the routing stops meaning the
// same thing on a screen the fixture does not cover.
const pierced: string[] = [];
for (const width of [60, 80, 100, 140, 200]) {
  for (const height of [20, 32, 50]) {
    for (const zoom of [1, 1.5, 2, 3]) {
      const sized = { width, height, title: "stress", selected: "t3", zoom };
      const painting = paintMap(graph, sized);
      for (const box of painting.hits) {
        const cell = (column: number, row: number) => painting.rows[row]?.[column] ?? " ";
        for (let column = box.x; column < box.x + box.w; column++) {
          for (const row of [box.y, box.y + box.h - 1]) {
            if (CROSSING.has(cell(column, row))) pierced.push(`${width}x${height}@${zoom} ${box.id} ${cell(column, row)}`);
          }
        }
        for (let row = box.y; row < box.y + box.h; row++) {
          for (const column of [box.x, box.x + box.w - 1]) {
            if (CROSSING.has(cell(column, row))) pierced.push(`${width}x${height}@${zoom} ${box.id} ${cell(column, row)}`);
          }
        }
      }
    }
  }
}
check(`no panel size draws a line through a box (${pierced.slice(0, 3).join(", ") || "none"})`, pierced.length === 0);

const openings = [...hits.values()].reduce((sum, box) => {
  let count = 0;
  for (let row = box.y; row < box.y + box.h; row++) {
    for (const column of [box.x, box.x + box.w - 1]) {
      if ("├┤╟╢".includes(glyphAt(column, row))) count++;
    }
  }
  return sum + count;
}, 0);
check(`connectors open the frame they land on (${openings} openings)`, openings > 0);

// Everything else steps back.
const count = (role: Role) => painted.roles.flat().filter((cell) => cell === role).length;
check(`edges are drawn and are edge-coloured (${count("edge")} cells)`, count("edge") > 0);
check("the title line is plain text", painted.roles[0]?.includes("text") === true);
check(`the warning line is warning-coloured (${count("warning")} cells)`, count("warning") > 0);

// The header carries the title and the view state only: the counts moved into the card,
// and a second key across the top just competed with the map.
const header = painted.rows[0]!;
check(`the header is the title and the view state (got "${header.trim()}")`, !/ready|claimed|blocked|done|dropped/.test(header));

// Every role the renderer can emit is painted somewhere in this frame.
const seen = new Set(painted.roles.flat());
const missing = ROLES.filter((role) => !seen.has(role));
check(`every role appears in a full frame (missing: ${missing.join(", ") || "none"})`, missing.length === 0);

// The text view is exactly the painted rows.
check("renderMap matches the painted rows", renderMap(graph, options) === painted.rows.join("\n"));
check("roles cover every cell", painted.roles.every((row) => row.length === options.width));
check("rows match the panel height", painted.rows.length === options.height);

// The legend is a card in the bottom-right corner: it ends on the row above the footer,
// hugs the right edge, keeps a clear row under the header, and every entry carries the
// colour of the mark it explains. A panel too short for the card keeps its rows for the
// map and draws no key at all.
const card = painted.legend;
check(
  `the legend card sits in the bottom-right corner, ending one column before the panel edge (${card ? `${card.x},${card.y} ${card.width}x${card.height}` : "none"})`,
  !!card && card.y > 1 && card.y + card.height === options.height - 1 && card.x + card.width === options.width - 1,
);
const keyed: Array<[string, Role]> = [
  // The selected row has no marker of its own: its first cell is a space that carries the
  // accent so the word lines up with the words below it.
  [" ", "selected"],
  ["●", "ready"],
  ["◐", "claimed"],
  ["○", "blocked"],
  ["✓", "done"],
  ["✗", "dropped"],
  ["◆", "map"],
];
const keyRoles = keyed.map((_, index) => painted.roles[card ? card.y + 1 + index : 0]?.[card ? card.x + 2 : 0]);
check(
  `each legend entry wears the colour it explains (got ${keyRoles.join(", ")})`,
  !!card && keyed.every(([, role], index) => keyRoles[index] === role),
);
const shortPanel = paintMap(graph, { ...options, height: 8 });
check("a panel with no room for the key keeps its rows for the map", shortPanel.legend === undefined);
const midPanel = paintMap(graph, { ...options, height: 14 });
check(
  `a middle panel drops the extras before a status (${midPanel.legend?.height ?? 0} rows high)`,
  midPanel.legend !== undefined && midPanel.legend.height < 9 && midPanel.legend.height >= 6,
);

// The palette, on a theme shaped like the host's.
const rgb = (r: number): RGBA => ({ r, g: r, b: r, a: 255 }) as RGBA;
const theme: ThemeColors = {
  text: {
    base: rgb(1),
    muted: rgb(2),
    faint: rgb(3),
    feedback: {
      error: { base: rgb(4) },
      warning: { base: rgb(5) },
      success: { base: rgb(6) },
      info: { base: rgb(7) },
    },
  },
  hue: {
    accent: { 100: rgb(10), 300: rgb(11), 400: rgb(12), 500: rgb(13) },
  },
};

const color = palette(theme);
check("the palette answers every role", ROLES.every((role) => color[role] !== undefined));
check("the blocked frame is the theme's yellow", color.blocked === theme.text.feedback.warning.base);
check("a done mark is the theme's green", color.done === theme.text.feedback.success.base);
check("a dropped mark is the theme's red", color.dropped === theme.text.feedback.error.base);
check("a closed frame is quieter than the name", color.settled === theme.text.faint);
check("ready, claimed, blocked and selected read apart", new Set([color.ready, color.claimed, color.blocked, color.selected]).size === 4);
check("the selected ticket is brighter than the map root", color.selected.r !== color.map.r);

const sparse: ThemeColors = {
  text: { ...theme.text },
  hue: { accent: {} },
};
const fallback = palette(sparse);
check("a theme with no accent ramp still colours the map", fallback.map !== undefined && fallback.selected !== undefined);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
