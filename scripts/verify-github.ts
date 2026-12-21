/**
 * The GitHub source turns one decoded GraphQL payload into the map graph, with no `gh`
 * process, network or repository behind it. These fixtures pin what the parser does with
 * labels, closures, outcomes, the map root and warnings, and follow the source warnings
 * through the painting entry point onto the frame's warning row.
 */

import { GRAPHQL, parseGithubMap, type GithubMapIssue, type GithubPayload, type GithubIssueNode } from "../src/source/github.ts";
import { paintMap } from "../src/render.ts";
import type { Ticket } from "../src/layout.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const MAP = 22;
const REMOTE = "example/repo";

interface NodeOptions {
  state?: "OPEN" | "CLOSED";
  stateReason?: "COMPLETED" | "NOT_PLANNED" | "REOPENED" | null;
  labels?: string[];
  labelsTotal?: number;
  assignee?: string;
  assigneesTotal?: number;
  blockedBy?: Array<number | { number: number; state: "OPEN" | "CLOSED" }>;
  blockedByTotal?: number;
}

const node = (number: number, options: NodeOptions = {}): GithubIssueNode => ({
  number,
  title: `Ticket ${number}`,
  state: options.state ?? "OPEN",
  stateReason: options.stateReason ?? null,
  url: `https://github.com/${REMOTE}/issues/${number}`,
  labels: {
    ...(options.labelsTotal !== undefined ? { totalCount: options.labelsTotal } : {}),
    nodes: (options.labels ?? []).map((name) => ({ name })),
  },
  assignees: {
    ...(options.assigneesTotal !== undefined ? { totalCount: options.assigneesTotal } : {}),
    nodes: options.assignee ? [{ login: options.assignee }] : [],
  },
  blockedBy: {
    ...(options.blockedByTotal !== undefined ? { totalCount: options.blockedByTotal } : {}),
    nodes: (options.blockedBy ?? []).map((blocker) =>
      typeof blocker === "number" ? { number: blocker, state: "OPEN" as const } : blocker,
    ),
  },
});

const issue = (nodes: GithubIssueNode[], subIssuesTotal?: number): GithubMapIssue => ({
  number: MAP,
  title: "Audit fixes",
  state: "OPEN",
  stateReason: null,
  url: `https://github.com/${REMOTE}/issues/${MAP}`,
  subIssues: {
    ...(subIssuesTotal !== undefined ? { totalCount: subIssuesTotal } : {}),
    nodes,
  },
});

const payload = (nodes: GithubIssueNode[] = [], subIssuesTotal?: number): GithubPayload => ({
  data: { repository: { issue: issue(nodes, subIssuesTotal) } },
});

const parse = (input: GithubPayload = payload()) => parseGithubMap(input, MAP, REMOTE);

const warningRowFor = (graph: ReturnType<typeof parse>) => {
  const view = { width: 160, height: 40, title: graph.title, selected: graph.tickets[0]?.id ?? "", zoom: 1 };
  const painting = paintMap(graph.tickets, { ...view, warnings: graph.warnings });
  return { painting, row: painting.rows[view.height - 2] ?? "" };
};

const rowShows = (graph: ReturnType<typeof parse>, warning: string | undefined) => {
  if (!warning) return false;
  const { painting, row } = warningRowFor(graph);
  return (
    graph.warnings.includes(warning) &&
    painting.options.warnings.includes(warning) &&
    painting.layout.warnings.length === 0 &&
    row.includes(`! ${warning}`)
  );
};

function thrownBy(run: () => unknown): string {
  try {
    run();
    return "(did not throw)";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

// A GraphQL error is reported by its first message even when some data came with it, and
// a response without the map issue names the issue that was looked up.
const errorPayload: GithubPayload = { ...payload(), errors: [{ message: "Could not resolve to an Issue" }] };
const gqlError = thrownBy(() => parse(errorPayload));
check(`a GraphQL error throws its message (got ${gqlError})`, gqlError === "Could not resolve to an Issue");
const missingIssue = thrownBy(() => parse({ data: { repository: {} } }));
check(
  `a missing map issue throws naming it (got ${missingIssue})`,
  missingIssue === `issue #${MAP} not found in ${REMOTE}`,
);
const noData = thrownBy(() => parse({}));
check(`a payload without data throws instead of returning an empty graph (got ${noData})`, noData === `issue #${MAP} not found in ${REMOTE}`);

// A valid `wayfinder:<type>` label chooses the type; another label or an unknown
// `wayfinder:` value leaves the ticket untyped rather than guessing one.
const typed = parse(
  payload([
    node(101, { labels: ["bug", "wayfinder:research"] }),
    node(102, { labels: ["wayfinder:prototype"] }),
    node(103, { labels: ["wayfinder:grilling"] }),
    node(104, { labels: ["wayfinder:task"], assignee: "alexzzzz", blockedBy: [101], state: "CLOSED", stateReason: "COMPLETED" }),
    node(105, { labels: ["wayfinder:task", "wayfinder:research"] }),
  ]),
);
const byId = new Map(typed.tickets.map((ticket) => [ticket.id, ticket]));
const types = ["gh:101", "gh:102", "gh:103", "gh:104", "gh:105"].map((id) => byId.get(id)?.type);
check(
  `wayfinder labels map to ticket types (got ${types.join(", ")})`,
  types.join() === "research,prototype,grilling,task,task",
);
const first = byId.get("gh:101");
check(
  "a healthy ticket keeps its id, title, status and url",
  first?.title === "Ticket 101" &&
    first?.status === "open" &&
    first?.url === `https://github.com/${REMOTE}/issues/101` &&
    typed.tickets[0]?.id === `gh:${MAP}` &&
    typed.tickets[0]?.type === "map",
);
const claimed = byId.get("gh:104");
check(
  "a healthy ticket keeps its assignee and blocker links",
  claimed?.assignee === "alexzzzz" &&
    claimed?.blockedBy.join() === "gh:101" &&
    claimed?.status === "closed" &&
    claimed?.outcome === "completed",
);
check("a healthy payload adds no warnings", typed.warnings.length === 0);

// How a closed ticket ended: GitHub's stateReason is the default and the
// `wayfinder:cancelled` label overrides a completed closure.
const outcomes = parse(
  payload([
    node(201, { labels: ["wayfinder:task"], state: "CLOSED", stateReason: "COMPLETED" }),
    node(202, { labels: ["wayfinder:task"], state: "CLOSED", stateReason: "NOT_PLANNED" }),
    node(203, { labels: ["wayfinder:task", "wayfinder:cancelled"], state: "CLOSED", stateReason: "COMPLETED" }),
    node(204, { labels: ["wayfinder:task", "wayfinder:cancelled"], state: "OPEN" }),
  ]),
);
const outcomeOf = (number: number) => outcomes.tickets.find((ticket) => ticket.id === `gh:${number}`);
check(
  `a completed closure is completed (got ${outcomeOf(201)?.outcome})`,
  outcomeOf(201)?.status === "closed" && outcomeOf(201)?.outcome === "completed",
);
check(
  `NOT_PLANNED is dropped (got ${outcomeOf(202)?.outcome})`,
  outcomeOf(202)?.status === "closed" && outcomeOf(202)?.outcome === "dropped",
);
check(
  `wayfinder:cancelled overrides a completed closure to dropped (got ${outcomeOf(203)?.outcome})`,
  outcomeOf(203)?.status === "closed" && outcomeOf(203)?.outcome === "dropped",
);
check(
  `an open ticket with wayfinder:cancelled stays open with no outcome (got ${outcomeOf(204)?.status}/${outcomeOf(204)?.outcome})`,
  outcomeOf(204)?.status === "open" && outcomeOf(204)?.outcome === undefined,
);

// The map root is the graph's root and the only map ticket: its title, url, status,
// outcome, empty blockers and warnings map along with the graph-level fields. With no
// sub-issues the graph holds only that open map card.
const empty = parse(payload());
const root = empty.tickets[0];
check(
  `empty sub-issues produce an open map-only graph (got ${empty.tickets.map((ticket) => `${ticket.id}/${ticket.type}/${ticket.status}`).join(", ") || "none"})`,
  empty.tickets.length === 1 &&
    root?.id === `gh:${MAP}` &&
    root?.type === "map" &&
    root?.status === "open" &&
    root?.outcome === undefined &&
    root?.title === "Audit fixes" &&
    root?.url === `https://github.com/${REMOTE}/issues/${MAP}` &&
    root?.blockedBy.length === 0 &&
    root?.warnings === undefined,
);
check(
  `the map root carries its id, title and url on the graph, with warnings kept off the ticket list (got ${empty.tickets.length} ticket, ${empty.id}, ${empty.title}, ${empty.url})`,
  empty.tickets.length === 1 &&
    empty.id === `gh:${MAP}` &&
    empty.title === "Audit fixes" &&
    empty.url === `https://github.com/${REMOTE}/issues/${MAP}` &&
    empty.warnings.length === 0,
);
const closedMap = parse({
  data: {
    repository: {
      issue: {
        ...issue([]),
        state: "CLOSED",
        stateReason: "NOT_PLANNED",
      },
    },
  },
});
const closedRoot = closedMap.tickets[0];
check(
  `a closed map root keeps its closed status and outcome (got ${closedRoot?.status}/${closedRoot?.outcome})`,
  closedMap.tickets.length === 1 &&
    closedRoot?.type === "map" &&
    closedRoot?.status === "closed" &&
    closedRoot?.outcome === "dropped",
);

// An untyped sub-issue is excluded and named in a warning; the warning stays on the
// graph rather than riding on the map card, so it reaches the painting as view input.
const untyped = parse(
  payload([
    node(301, { labels: ["wayfinder:task"] }),
    node(302),
    node(303, { labels: ["bug", "needs-triage"] }),
    node(304, { labels: ["wayfinder:banana"] }),
    node(305, { labels: ["wayfinder:map"] }),
  ]),
);
const untypedIds = untyped.tickets.map((ticket) => ticket.id);
check(
  `untyped sub-issues are excluded while healthy ones stay (got ${untypedIds.join(", ")})`,
  untypedIds.join() === `gh:${MAP},gh:301`,
);
const untypedWarnings = untyped.warnings;
check(
  `each untyped sub-issue warns with its issue number (got ${untypedWarnings.join("; ") || "none"})`,
  [302, 303, 304, 305].every((number) => untypedWarnings.some((warning) => warning.includes(`#${number}`))) &&
    !untypedWarnings.some((warning) => warning.includes("#301")) &&
    untypedWarnings.length === 4,
);
const mapCard = untyped.tickets.find((ticket) => ticket.type === "map");
check(
  "source warnings stay on the graph, not on the map ticket",
  mapCard?.warnings === undefined && untyped.warnings.length === 4,
);

// The parsed tickets go through the painting entry point with the graph's warnings as
// view input: the warnings reach the frame's row without a ticket-id prefix and stay
// separate from the layout's own warning list.
const untypedView = { width: 160, height: 40, title: untyped.title, selected: "gh:301", zoom: 1 };
const untypedPainting = paintMap(untyped.tickets, { ...untypedView, warnings: untyped.warnings });
const untypedRow = untypedPainting.rows[untypedView.height - 2] ?? "";
check(
  `the frame's warning row shows the source warning (got "${untypedRow.trim()}")`,
  untypedRow.includes(`! ${untypedWarnings[0]}`),
);
check(`source warnings render without a ticket-id prefix (got "${untypedRow.trim()}")`, !untypedRow.includes(`! gh:${MAP}:`));
check(
  "the frame receives every source warning as view input while the layout list stays empty",
  untypedWarnings.length === 4 &&
    untypedRow.includes("#303") &&
    untypedPainting.options.warnings.length === 4 &&
    untypedWarnings.every((warning) => untypedPainting.options.warnings.includes(warning)) &&
    untypedPainting.layout.warnings.length === 0,
);

// Layout warnings from a cycle and from a blocker outside the map stay alongside the
// source warning, and both kinds appear together on the warning row when they fit.
const combined = parse(
  payload([
    node(401, { labels: ["wayfinder:task"], blockedBy: [402] }),
    node(402, { labels: ["wayfinder:task"], blockedBy: [401] }),
    node(403, { labels: ["wayfinder:task"], blockedBy: [999] }),
    node(404),
  ]),
);
const combinedView = { width: 180, height: 44, title: combined.title, selected: "gh:403", zoom: 2 };
const combinedPainting = paintMap(combined.tickets, { ...combinedView, warnings: combined.warnings });
const combinedWarnings = combinedPainting.layout.warnings;
const combinedSource = combinedPainting.options.warnings;
check(
  `layout warnings appear alongside source warnings (got ${combinedWarnings.join("; ")})`,
  combinedSource.includes("#404 has no wayfinder:<type> label") &&
    combinedWarnings.includes("cycle: gh:401 -> gh:402 -> gh:401") &&
    combinedWarnings.includes('unknown blocker "gh:999" on gh:403'),
);
const combinedRow = combinedPainting.rows[combinedView.height - 2] ?? "";
check(
  `the warning row shows source and layout warnings together (got "${combinedRow.trim()}")`,
  combinedRow.includes("! #404 has no wayfinder:<type> label") &&
    combinedRow.includes("cycle: gh:401 -> gh:402 -> gh:401") &&
    combinedRow.includes('unknown blocker "gh:999" on gh:403'),
);

// A ticket's own warning keeps its ticket-id prefix while the map card's stays bare.
const prefixGraph: Ticket[] = [
  { id: `gh:${MAP}`, title: "Audit fixes", type: "map", status: "open", blockedBy: [], warnings: ["map source warning"] },
  { id: "gh:501", title: "Per-ticket note", type: "task", status: "open", blockedBy: [], warnings: ["per-ticket warning"] },
];
const prefixWarnings = paintMap(prefixGraph, { width: 160, height: 40, title: "warning prefixes", selected: "gh:501", zoom: 1 }).layout
  .warnings;
check(
  `a map-card warning is bare and a ticket warning keeps its id (got ${prefixWarnings.join("; ")})`,
  prefixWarnings[0] === "map source warning" && prefixWarnings.includes("gh:501: per-ticket warning"),
);

// The single GraphQL query asks for totalCount beside every collection it fetches, and
// stays one operation with no pagination cursor.
const queriedCollections = ["subIssues", "labels", "assignees", "blockedBy"];
check(
  "the GraphQL query asks for totalCount beside sub-issues, labels, assignees and blockers",
  queriedCollections.every((collection) => new RegExp(`${collection}\\([^)]*\\)\\{\\s*totalCount`).test(GRAPHQL)) &&
    (GRAPHQL.match(/\bquery\(/g) ?? []).length === 1 &&
    !/\bafter\s*:|\bcursor\b/.test(GRAPHQL),
);

// Equal returned and total counts are healthy and add no warning.
const healthyTotals = parse(
  payload(
    [
      node(601, {
        labels: ["wayfinder:task"],
        labelsTotal: 1,
        assignee: "alexzzzz",
        assigneesTotal: 1,
        blockedBy: [602],
        blockedByTotal: 1,
      }),
      node(602, { labels: ["wayfinder:research"], labelsTotal: 1, assigneesTotal: 0, blockedByTotal: 0 }),
    ],
    2,
  ),
);
check(
  `healthy collections with equal totals add no warning (got ${healthyTotals.warnings.join("; ") || "none"})`,
  healthyTotals.warnings.length === 0,
);

const truncationCase = (
  graph: ReturnType<typeof parse>,
  name: string,
  describes: string,
  scope: string,
  extra?: (warning: string) => boolean,
) => {
  const warning = graph.warnings.find((entry) => entry.includes(name));
  check(
    `truncated ${name} warn naming ${describes} (got ${graph.warnings.join("; ") || "none"})`,
    graph.warnings.length === 1 && warning !== undefined && warning.includes(scope) && (extra?.(warning) ?? true),
  );
  check(
    `the ${name} truncation warning reaches the frame's warning row (got "${warningRowFor(graph).row.trim()}")`,
    rowShows(graph, warning),
  );
};

// Fewer returned nodes than totalCount for each collection warns on the map card and reaches
// the frame's warning row through the painting entry point.
const truncatedSubIssues = parse(payload([node(611, { labels: ["wayfinder:task"] })], 5));
truncationCase(
  truncatedSubIssues,
  "sub-issues",
  "the map issue and counts",
  `#${MAP}`,
  (warning) => warning.includes("1") && warning.includes("5"),
);

const truncatedBlockers = parse(
  payload([
    node(621, { labels: ["wayfinder:task"], blockedBy: [622], blockedByTotal: 30 }),
    node(622, { labels: ["wayfinder:task"], blockedByTotal: 0 }),
  ]),
);
truncationCase(truncatedBlockers, "blockers", "the ticket and collection", "#621");

const truncatedLabels = parse(payload([node(631, { labels: ["wayfinder:task"], labelsTotal: 20 })]));
truncationCase(truncatedLabels, "labels", "the ticket and collection", "#631");

const truncatedAssignees = parse(
  payload([node(641, { labels: ["wayfinder:task"], assignee: "alexzzzz", assigneesTotal: 5 })]),
);
truncationCase(truncatedAssignees, "assignees", "the ticket and collection", "#641");

// An untyped sub-issue and a truncated collection both keep their warnings in the graph,
// while the frame's warning row still shows a source warning.
const untypedAndTruncated = parse(payload([node(651), node(652, { labels: ["wayfinder:task"] })], 3));
const bothWarnings = untypedAndTruncated.warnings;
const truncatedWarning = bothWarnings.find((warning) => warning.includes("sub-issues"));
const untypedWarning = bothWarnings.find((warning) => warning.includes("#651") && warning.includes("wayfinder:<type>"));
const bothRow = warningRowFor(untypedAndTruncated);
check(
  `an untyped sub-issue and a truncated collection both warn (got ${bothWarnings.join("; ") || "none"})`,
  bothWarnings.length === 2 && truncatedWarning !== undefined && untypedWarning !== undefined,
);
const bothMapCard = untypedAndTruncated.tickets.find((ticket) => ticket.type === "map");
check(
  "both warnings stay on the graph and reach the painting as view input",
  bothWarnings.every((warning) => bothMapCard?.warnings === undefined && bothRow.painting.options.warnings.includes(warning)) &&
    bothMapCard?.warnings === undefined &&
    bothRow.painting.layout.warnings.length === 0,
);
check(
  `the warning row shows both source warnings when they fit (got "${bothRow.row.trim()}")`,
  bothRow.row.trimStart().startsWith("! ") &&
    bothWarnings.every((warning) => bothRow.row.includes(warning)),
);

// A long source warning shares the warning row with layout warnings and is clipped to the
// room left of the legend card: the card's cells stay exactly as they were without it.
const longWarning = "a source warning long enough to run under the legend card on the right";
const warningTickets = (): Ticket[] => [
  { id: `gh:${MAP}`, title: "Audit fixes", type: "map", status: "open", blockedBy: [] },
  { id: "gh:701", title: "Warning row owner", type: "task", status: "open", blockedBy: ["gh:999"] },
];
const warningView = { width: 80, height: 30, title: "warning clipping", selected: "gh:701", zoom: 1 };
const longPainting = paintMap(warningTickets(), { ...warningView, warnings: [longWarning] });
const plainPainting = paintMap(warningTickets(), warningView);
const warningCard = longPainting.legend;
const warningRow = longPainting.rows[warningView.height - 2] ?? "";
const layoutWarning = longPainting.layout.warnings.find((warning) => warning.includes('unknown blocker "gh:999"'));
check(
  `a source warning shares the warning row with layout warnings (got "${warningRow.trim()}")`,
  longPainting.options.warnings.includes(longWarning) &&
    layoutWarning !== undefined &&
    warningRow.trimStart().startsWith("! a source warning"),
);
const cardCovered: string[] = [];
if (!warningCard) cardCovered.push("no legend card");
else {
  for (let y = warningCard.y; y < warningCard.y + warningCard.height; y++) {
    for (let x = warningCard.x; x < warningCard.x + warningCard.width; x++) {
      if (
        longPainting.cells[y]?.[x] !== plainPainting.cells[y]?.[x] ||
        longPainting.roles[y]?.[x] !== plainPainting.roles[y]?.[x]
      ) {
        cardCovered.push(`${x},${y}`);
      }
    }
  }
}
check(
  `a source warning never draws over the legend card (${cardCovered.slice(0, 3).join("; ") || "none"})`,
  warningCard !== undefined && cardCovered.length === 0,
);
check(
  `a long source warning is clipped away from the legend card (got "${warningRow.trim()}")`,
  warningCard !== undefined &&
    warningRow.slice(0, warningCard.x).includes("a source warning") &&
    warningRow.slice(0, warningCard.x).includes("…"),
);

// Issue text from GitHub is cleaned before it enters the map model: C0 controls, DEL,
// C1 controls and bidirectional embedding/override/isolate controls are stripped from
// the map title, each ticket title and each assignee, while ordinary Unicode stays.
const FORBIDDEN_CONTROL = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;
const FORBIDDEN_CONTROL_ALL = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const stripControls = (value: string) => value.replace(FORBIDDEN_CONTROL_ALL, "");
const dirtyMapTitle = `地图 \x1b[31mMap\x07\n\t\u202Eover\u2066ride\u2069 🚀`;
const dirtyTicketTitle = `\x1b[0mTicket 🚀 地图 cafe\u0301\x07\n\t\u202Etwo\u2066x\u2069`;
const dirtyAssignee = `al\x1b[0mice\x07\n\t\u202Ezz`;
const cleanMapTitle = `地图 [31mMapoverride 🚀`;
const cleanTicketTitle = `[0mTicket 🚀 地图 cafe\u0301twox`;
const cleanAssignee = `al[0micezz`;
const dirtyPayload: GithubPayload = {
  data: {
    repository: {
      issue: {
        ...issue([]),
        title: dirtyMapTitle,
        subIssues: {
          totalCount: 1,
          nodes: [node(801, { labels: ["wayfinder:task"], assignee: dirtyAssignee })],
        },
      },
    },
  },
};
dirtyPayload.data!.repository!.issue!.subIssues.nodes[0]!.title = dirtyTicketTitle;
const cleaned = parse(dirtyPayload);
const cleanedRoot = cleaned.tickets.find((ticket) => ticket.type === "map");
const cleanedTicket = cleaned.tickets.find((ticket) => ticket.id === "gh:801");
check(
  `the parsed graph title and map card title drop control characters (got "${cleaned.title}" / "${cleanedRoot?.title}")`,
  cleaned.title === cleanMapTitle &&
    cleaned.title === stripControls(dirtyMapTitle) &&
    cleanedRoot?.title === cleanMapTitle &&
    !FORBIDDEN_CONTROL.test(cleaned.title) &&
    !FORBIDDEN_CONTROL.test(cleanedRoot?.title ?? ""),
);
check(
  `the parsed ticket title and assignee drop control characters (got "${cleanedTicket?.title}" / "${cleanedTicket?.assignee}")`,
  cleanedTicket?.title === cleanTicketTitle &&
    cleanedTicket?.title === stripControls(dirtyTicketTitle) &&
    cleanedTicket?.assignee === cleanAssignee &&
    cleanedTicket?.assignee === stripControls(dirtyAssignee) &&
    !FORBIDDEN_CONTROL.test(cleanedTicket?.title ?? "") &&
    !FORBIDDEN_CONTROL.test(cleanedTicket?.assignee ?? ""),
);
check(
  "cleaning keeps CJK, emoji and combining marks intact",
  cleaned.title?.includes("地图") === true &&
    cleaned.title?.includes("🚀") === true &&
    cleanedTicket?.title?.includes("🚀 地图") === true &&
    cleanedTicket?.title?.includes("cafe\u0301twox") === true,
);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
