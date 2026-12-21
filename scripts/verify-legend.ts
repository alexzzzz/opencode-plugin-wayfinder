/**
 * The key has to tell the truth: the colour of a row's mark is the colour the map paints
 * that state, and the colour of its word is the colour of ordinary text. A key that
 * drifts from the map teaches the wrong thing, and nothing on screen looks broken.
 *
 * Colours are compared through the palette on a theme shaped like the host's, so the
 * check follows a theme change instead of hard-coding a hex.
 */

import type { RGBA } from "@opentui/core";
import { ROLES, type Role } from "../src/grid.ts";
import { inLegend, paintMap } from "../src/render.ts";
import { palette, type ThemeColors } from "../src/palette.ts";
import { legendPlan } from "../src/legend.ts";
import { pressAt, resolveClick } from "../src/click.ts";
import { zoomAt } from "../src/view.ts";
import { mapFrame } from "./frame.ts";
import type { Ticket } from "../src/layout.ts";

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
  hue: { accent: { 100: rgb(10), 300: rgb(11), 400: rgb(12), 500: rgb(13) } },
};
const colour = palette(theme);
const same = (a?: RGBA, b?: RGBA) => !!a && !!b && a.r === b.r && a.g === b.g && a.b === b.b;

// One ticket per state, plus the map itself, so every row of the card has a real block to
// point at.
const root: Ticket = { id: "m1", title: "Map", type: "map", status: "open", blockedBy: [] };
const tickets: Ticket[] = [
  root,
  { id: "r1", title: "Ready one", type: "task", status: "open", blockedBy: [] },
  { id: "s1", title: "Selected one", type: "task", status: "open", blockedBy: [] },
  { id: "c1", title: "Claimed one", type: "task", status: "open", blockedBy: [], assignee: "alexzzzz" },
  { id: "b1", title: "Blocked one", type: "task", status: "open", blockedBy: ["r1", "c1"] },
  { id: "d1", title: "Done one", type: "task", status: "closed", blockedBy: [] },
  { id: "x1", title: "Dropped one", type: "task", status: "closed", outcome: "dropped", blockedBy: [] },
];

const options = { width: 200, height: 60, title: "legend check", selected: "s1", zoom: 2 };
const painted = paintMap(tickets, options);
const card = painted.legend;
const hits = new Map(painted.hits.map((hit) => [hit.id, hit]));

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

if (!card) {
  console.log("FAIL the panel is too short for a legend card");
  process.exit(1);
}

const roleAt = (x: number, y: number): Role | undefined => painted.roles[y]?.[x];
const entryCell = (index: number, offset: number) => roleAt(card.x + 2 + offset, card.y + 1 + index);
const rowOf = (role: Role) => painted.legend?.entries.findIndex((entry) => entry.role === role) ?? -1;

// The mark of a state, as the map draws it: two cells into the top border of its box.
const markRole = (id: string) => {
  const box = hits.get(id)!;
  return roleAt(box.x + 2, box.y);
};
// The block's own colour: the frame of a ticket in that state.
const frameRole = (id: string) => {
  const box = hits.get(id)!;
  return roleAt(box.x, box.y);
};

const states: Array<[Role, string, string]> = [
  ["ready", "r1", "a ready ticket"],
  ["claimed", "c1", "a claimed ticket"],
  ["blocked", "b1", "a blocked ticket"],
  ["done", "d1", "a completed ticket"],
  ["dropped", "x1", "a dropped ticket"],
  ["map", "m1", "the map root"],
];

for (const [role, id, label] of states) {
  const index = rowOf(role);
  check(`${label}: the key has a row for it (${index >= 0 ? "yes" : "no"})`, index >= 0);
  if (index < 0) continue;
  const drawn = markRole(id);
  check(
    `${label}: the key's mark is the map's mark colour (${colour[role].r} vs ${drawn ? colour[drawn].r : "none"})`,
    same(colour[role], drawn ? colour[drawn] : undefined) && drawn === role,
  );
  const block = frameRole(id);
  check(
    `${label}: the key's word is the block's colour (${entryCell(index, 2) ?? "none"} vs ${block ?? "none"})`,
    entryCell(index, 2) === block,
  );
}

// Selection is a frame, not a state, so its row has no mark: the word alone says what the
// doubled accent frame means.
const selectedRow = rowOf("selected");
const selectedBox = hits.get("s1")!;
const charAt = (x: number, y: number) => painted.rows[y]?.[x] ?? " ";
check("the key explains selection", selectedRow >= 0);
if (selectedRow >= 0) {
  check(
    `the selected row has no mark of its own (got "${charAt(card.x + 2, card.y + 1 + selectedRow)}${charAt(card.x + 3, card.y + 1 + selectedRow)}")`,
    charAt(card.x + 2, card.y + 1 + selectedRow) === " " &&
      charAt(card.x + 3, card.y + 1 + selectedRow) === " " &&
      charAt(card.x + 4, card.y + 1 + selectedRow) === "s",
  );
  check(
    `the selected row's word is the frame's accent (got ${entryCell(selectedRow, 2)})`,
    entryCell(selectedRow, 2) === roleAt(selectedBox.x, selectedBox.y) &&
      roleAt(selectedBox.x, selectedBox.y) === "selected",
  );
}

// No role in the key is invented: every row names something the renderer can emit.
check(
  "every key row names a real role",
  (card.entries ?? []).every((entry) => ROLES.includes(entry.role)),
);

// The returned rectangle is the card itself: its right edge is the column of the card's
// right border, one column before the panel edge. The last column beside the card is map
// space, so a press there clears the selection, the wheel there is not ignored, and the
// framed map keeps it.
const lastColumn = options.width - 1;
const cardRight = card.x + card.width - 1;
const planned = legendPlan(options.height);
check(
  `the legend rectangle ends one column before the panel edge (${card.x}+${card.width} vs ${lastColumn})`,
  card.x + card.width === lastColumn && card.width === planned.width,
);
check(
  `the card's right border sits in the column before the last (got "${charAt(cardRight, card.y + 1)}")`,
  cardRight === options.width - 2 &&
    charAt(cardRight, card.y + 1) === "│" &&
    !inLegend(painted, lastColumn, card.y + 1),
);

const lastPress = pressAt(painted, lastColumn, card.y + 1);
const lastClick = resolveClick(lastPress, undefined, 1000);
check("the last column beside the legend is not chrome", lastPress.chrome !== true && lastPress.id === undefined);
check(
  `a press on the last column beside the legend clears the selection (got ${lastClick.clear === true ? "clear" : "keep"})`,
  lastClick.clear === true && lastClick.select === undefined && lastClick.open === undefined,
);
const cardPress = pressAt(painted, card.x + 2, card.y + 1);
const cardClick = resolveClick(cardPress, undefined, 1000);
check("a press on the real legend card is chrome", cardPress.chrome === true && cardPress.id === undefined);
check(
  "a press on the real legend card selects nothing, clears nothing and opens nothing",
  cardClick.select === undefined && cardClick.open === undefined && cardClick.clear !== true,
);

const nextZoom = paintMap(tickets, { ...options, zoom: 3 });
const wheelBeside = zoomAt(painted, nextZoom, { x: lastColumn, y: card.y + 1 });
check(
  `the wheel over the last column beside the legend is not ignored (got ${wheelBeside.zoom}x)`,
  wheelBeside.zoom === nextZoom.options.zoom && wheelBeside.zoom !== painted.options.zoom,
);

// Framing reads the corrected rectangle: a box sitting on the last column keeps its border
// instead of being cut out as part of the card.
const framingTickets: Ticket[] = [{ id: "f1", title: "Framed ticket", type: "task", status: "open", blockedBy: [] }];
let framed: ReturnType<typeof paintMap> | undefined;
let framedRow = -1;
for (let panX = 0; panX <= 40 && !framed; panX++) {
  for (let panY = 0; panY <= 30; panY++) {
    const candidate = paintMap(framingTickets, { width: 40, height: 30, title: "framing", selected: "f1", zoom: 1, panX, panY });
    const framingCard = candidate.legend;
    const hit = candidate.hits[0]!;
    if (!framingCard) continue;
    if (hit.x + hit.w === 40 && hit.y > framingCard.y && hit.y + hit.h - 1 < framingCard.y + framingCard.height) {
      framed = candidate;
      framedRow = hit.y;
      break;
    }
  }
}
check("the framing fixture places a box on the last column inside the card rows", framed !== undefined);
if (framed) {
  const lastChar = (mapFrame(framed).split("\n")[framedRow] ?? "")[39] ?? " ";
  check(
    `map framing keeps the last column beside the legend (got "${lastChar}")`,
    !/\s/.test(lastChar) && framed.cells[framedRow]![39] === lastChar,
  );
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
