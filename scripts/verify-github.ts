/**
 * The GitHub source turns one decoded GraphQL payload into the map graph, with no `gh`
 * process, network or repository behind it. These fixtures pin what the parser does with
 * labels, closures, outcomes and missing map sections, and follow the source warnings
 * through the painting entry point onto the frame's warning row.
 */

import { parseGithubMap, type GithubMapIssue, type GithubPayload, type GithubIssueNode } from "../src/source/github.ts";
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
  assignee?: string;
  blockedBy?: Array<number | { number: number; state: "OPEN" | "CLOSED" }>;
}

const node = (number: number, options: NodeOptions = {}): GithubIssueNode => ({
  number,
  title: `Ticket ${number}`,
  state: options.state ?? "OPEN",
  stateReason: options.stateReason ?? null,
  url: `https://github.com/${REMOTE}/issues/${number}`,
  labels: { nodes: (options.labels ?? []).map((name) => ({ name })) },
  assignees: { nodes: options.assignee ? [{ login: options.assignee }] : [] },
  blockedBy: {
    nodes: (options.blockedBy ?? []).map((blocker) =>
      typeof blocker === "number" ? { number: blocker, state: "OPEN" as const } : blocker,
    ),
  },
});

const SECTIONS = [
  "## Destination",
  "A map that tells the truth.",
  "",
  "## Notes",
  "Read the map before starting a ticket.",
  "",
  "## Decisions so far",
  "- Keep one GitHub request",
  "- Show every source warning",
  "",
  "## Not yet specified",
  "- How many warnings fit",
  "",
  "## Out of scope",
  "- Paginating GitHub",
].join("\n");

const issue = (nodes: GithubIssueNode[], body: string): GithubMapIssue => ({
  number: MAP,
  title: "Audit fixes",
  state: "OPEN",
  stateReason: null,
  url: `https://github.com/${REMOTE}/issues/${MAP}`,
  body,
  subIssues: { nodes },
});

const payload = (nodes: GithubIssueNode[] = [], body = SECTIONS): GithubPayload => ({
  data: { repository: { issue: issue(nodes, body) } },
});

const parse = (input: GithubPayload = payload()) => parseGithubMap(input, MAP, REMOTE);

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

// The parsed map sections remain part of the model contract, and sections absent from
// the body read as empty rather than carrying stale or guessed text.
const sections = parse(payload([], SECTIONS));
check(
  "the destination and notes come from their map sections",
  sections.destination === "A map that tells the truth." &&
    sections.notes === "Read the map before starting a ticket.",
);
check(
  `decisions, fog and out-of-scope bullets come from their map sections (got ${JSON.stringify([sections.decisions, sections.fog, sections.outOfScope])})`,
  JSON.stringify(sections.decisions) === JSON.stringify(["Keep one GitHub request", "Show every source warning"]) &&
    JSON.stringify(sections.fog) === JSON.stringify(["How many warnings fit"]) &&
    JSON.stringify(sections.outOfScope) === JSON.stringify(["Paginating GitHub"]),
);
const bare = parse(payload([], "The body has no map sections at all."));
check(
  "missing map sections read as empty",
  bare.destination === "" && bare.notes === "" && bare.decisions.length === 0 && bare.fog.length === 0 && bare.outOfScope.length === 0,
);

// An untyped sub-issue is excluded and named in a warning; the warning also rides on
// the map card so the layout and frame can show it.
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
  "source warnings ride on the map card's warning field",
  mapCard?.warnings !== undefined &&
    mapCard.warnings.length === untyped.warnings.length &&
    mapCard.warnings.every((warning, index) => warning === untyped.warnings[index]),
);

// The parsed tickets go through the painting entry point: the warning reaches the
// frame's warning row without a ticket-id prefix, while the graph keeps every warning
// although the row shows only one line.
const untypedView = { width: 160, height: 40, title: untyped.title, selected: "gh:301", zoom: 1 };
const untypedPainting = paintMap(untyped.tickets, untypedView);
const untypedRow = untypedPainting.rows[untypedView.height - 2] ?? "";
check(
  `the frame's warning row shows the source warning (got "${untypedRow.trim()}")`,
  untypedRow.includes(`! ${untypedWarnings[0]}`),
);
check(`map-card warnings render without a ticket-id prefix (got "${untypedRow.trim()}")`, !untypedRow.includes(`! gh:${MAP}:`));
check(
  "the frame shows one warning line while the graph keeps every source warning",
  untypedWarnings.length === 4 &&
    !untypedRow.includes("#303") &&
    !untypedRow.includes("#304") &&
    !untypedRow.includes("#305") &&
    untypedPainting.layout.warnings.length === 4 &&
    untypedWarnings.every((warning) => untypedPainting.layout.warnings.includes(warning)),
);

// Layout warnings from a cycle and from a blocker outside the map stay alongside the
// source warning, with their existing text, even though the row shows the first one.
const combined = parse(
  payload([
    node(401, { labels: ["wayfinder:task"], blockedBy: [402] }),
    node(402, { labels: ["wayfinder:task"], blockedBy: [401] }),
    node(403, { labels: ["wayfinder:task"], blockedBy: [999] }),
    node(404),
  ]),
);
const combinedView = { width: 180, height: 44, title: combined.title, selected: "gh:403", zoom: 2 };
const combinedPainting = paintMap(combined.tickets, combinedView);
const combinedWarnings = combinedPainting.layout.warnings;
check(
  `layout warnings appear alongside source warnings (got ${combinedWarnings.join("; ")})`,
  combinedWarnings.includes("#404 has no wayfinder:<type> label") &&
    combinedWarnings.includes("cycle: gh:401 -> gh:402 -> gh:401") &&
    combinedWarnings.includes('unknown blocker "gh:999" on gh:403'),
);
const combinedRow = combinedPainting.rows[combinedView.height - 2] ?? "";
check(
  `the combined map still shows a source warning first (got "${combinedRow.trim()}")`,
  combinedRow.includes("! #404 has no wayfinder:<type> label") && !combinedRow.includes("gh:401 ->"),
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

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
