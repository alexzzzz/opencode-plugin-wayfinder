/**
 * Prototype harness: a synthetic 40-ticket wayfinder map rendered at the sizes a
 * real panel gets. Run with `bun scripts/prototype.ts`.
 */

import { renderDetail, renderOverview } from "../src/render.ts";
import type { Ticket, TicketType } from "../src/layout.ts";

const T = (id: string, title: string, type: TicketType, status: Ticket["status"], blockedBy: string[] = [], assignee?: string): Ticket => ({
  id,
  title,
  type,
  status,
  blockedBy,
  assignee,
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
  T("t010", "Frontier computation", "grilling", "closed", ["t004"]),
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
const title = "wayfinder map · opencode-plugin-wayfinder";

const frames: Array<[string, string]> = [
  [
    "overview · panel 80x30",
    renderOverview(tickets, { width: 80, height: 30, title, selected }),
  ],
  [
    "overview · fullscreen 150x45",
    renderOverview(tickets, { width: 150, height: 45, title, selected }),
  ],
  [
    "detail · panel 80x30",
    renderDetail(tickets, { width: 80, height: 30, title, selected }),
  ],
  [
    "detail · narrow 62x24",
    renderDetail(tickets, { width: 62, height: 24, title, selected }),
  ],
];

for (const [label, frame] of frames) {
  console.log(`\n=== ${label} ===`);
  console.log(frame);
}
