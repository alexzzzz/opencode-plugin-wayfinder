/**
 * Prototype harness: a synthetic 40-ticket wayfinder map rendered at the sizes a
 * real panel gets, at the zoom steps that change what a ticket shows.
 *
 * `bun scripts/prototype.ts` writes `notes/frames.txt` and prints a one-line summary.
 * Add `--print` to see the frames themselves.
 */

import { writeFileSync } from "node:fs";
import { renderMap } from "../src/render.ts";
import type { Ticket, TicketType } from "../src/layout.ts";

const T = (
  id: string,
  title: string,
  type: TicketType,
  status: Ticket["status"],
  blockedBy: string[] = [],
  assignee?: string,
  outcome?: Ticket["outcome"],
): Ticket => ({
  id,
  title,
  type,
  status,
  blockedBy,
  assignee,
  outcome,
});

const tickets: Ticket[] = [
  T("t001", "Map source layer", "grilling", "closed"),
  T("t002", "Terminal render primitives", "research", "closed"),
  T("t003", "Map detection in a repo", "grilling", "open"),
  T("t004", "Ticket identity", "grilling", "closed"),
  T("t005", "Theme tokens for status", "prototype", "open"),

  T("t006", "Graph layout in a panel", "prototype", "open", ["t002"], "alexzzzz"),
  T("t007", "Section parser for map.md", "task", "open", ["t001", "t004"]),
  T("t008", "Issue fetcher over GraphQL", "task", "open", ["t001"]),
  T("t009", "Sub-issue traversal", "task", "closed", ["t001"]),
  T("t010", "Frontier computation", "grilling", "closed", ["t004"], undefined, "dropped"),
  T("t011", "Warnings for lost blockers", "grilling", "open", ["t004"]),

  T("t012", "Node contents per zoom", "grilling", "open", ["t006"]),
  T("t013", "Overview glyph set", "prototype", "open", ["t006", "t005"]),
  T("t014", "Edge lanes and crossing", "prototype", "open", ["t006"]),
  T("t015", "Detail neighbourhood", "prototype", "open", ["t006"]),
  T("t016", "Transport without gh", "grilling", "open", ["t008"]),
  T("t017", "Local blocked_by field", "grilling", "open", ["t007"]),
  T("t018", "Name fallback matching", "grilling", "open", ["t007", "t011"]),
  T("t019", "Graph cache lifetime", "grilling", "open", ["t009", "t003"]),

  T("t020", "Opening and refreshing", "grilling", "open", ["t016", "t012"]),
  T("t021", "Slash command bindings", "grilling", "open", ["t012"]),
  T("t022", "Panel or fullscreen", "grilling", "open", ["t012"]),
  T("t023", "Refresh policy", "grilling", "open", ["t016", "t019"]),
  T("t024", "Error states", "grilling", "open", ["t011", "t016"]),
  T("t025", "Fullscreen page route", "prototype", "open", ["t022"]),
  T("t026", "Selection movement", "prototype", "open", ["t012"]),
  T("t027", "Open ticket action", "prototype", "open", ["t020"]),
  T("t028", "Closed ticket rendering", "prototype", "open", ["t013"]),
  T("t029", "Header and footer budget", "prototype", "open", ["t012", "t013"]),

  T("t030", "Narrow panel fallback", "prototype", "open", ["t025", "t029"]),
  T("t031", "Empty map guidance", "grilling", "open", ["t024"]),
  T("t032", "Cycle guard", "task", "open", ["t014"]),
  T("t033", "Large map paging", "grilling", "open", ["t019", "t014"]),
  T("t034", "Focus and key scope", "grilling", "open", ["t021", "t026"]),

  T("t035", "Mouse hit testing", "prototype", "open", ["t026"]),
  T("t036", "Toast on refresh fail", "prototype", "open", ["t024"]),
  T("t037", "README and install", "task", "open", ["t034"]),
  T("t038", "npm packaging", "task", "open", ["t037"]),
  T("t039", "Fog on the graph", "grilling", "open", ["t013"]),
  T("t040", "Out of scope section", "grilling", "open", ["t039"]),
];

const selected = "t006";
const title = "wayfinder map · @alexzzzz/opencode-wayfinder-plugin";

// The map is a card above the columns, as in a real map.
const root: Ticket = { id: "m001", title, type: "map", status: "open", blockedBy: [] };
const rooted = tickets.map((ticket) => ({ ...ticket, parent: root.id }));
const graph = [root, ...rooted];

const frames: Array<[string, string]> = [
  ["glyphs · panel 80x30 · 0.5x", renderMap(graph, { width: 80, height: 30, title, selected, zoom: 0.5 })],
  ["glyphs · fullscreen 150x45 · 0.75x", renderMap(graph, { width: 150, height: 45, title, selected, zoom: 0.75 })],
  ["boxes · panel 80x30 · 1x", renderMap(graph, { width: 80, height: 30, title, selected })],
  ["boxes · panel 80x30 · 1.5x", renderMap(graph, { width: 80, height: 30, title, selected, zoom: 1.5 })],
  ["boxes · panel 80x30 · 3x", renderMap(graph, { width: 80, height: 30, title, selected, zoom: 3 })],
  ["boxes · fullscreen 150x45 · 2x", renderMap(graph, { width: 150, height: 45, title, selected, zoom: 2 })],
];

const record = frames.map(([label, frame]) => `\n=== ${label} ===\n${frame}`).join("\n") + "\n";
const written = new URL("../notes/frames.txt", import.meta.url);
writeFileSync(written, record.replace(/\n/g, "\r\n"), "utf8");

// The frames are the record this repo reads changes against, so the command that rebuilds
// them writes them. Printing is the exception: a reader who wants the picture passes
// `--print`, and an agent that only needs to know the record is current reads one line.
if (process.argv.includes("--print")) {
  for (const [label, frame] of frames) {
    console.log(`\n=== ${label} ===`);
    console.log(frame);
  }
} else {
  console.log(`${frames.length} frames written to notes/frames.txt — pass --print to see them`);
}
