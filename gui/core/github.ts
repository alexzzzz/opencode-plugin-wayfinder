/**
 * GitHub payload parsing, shared by the TUI source and the desktop GUI source.
 *
 * One `gh api graphql` request returns the map issue and every sub-issue with its
 * state, labels, assignee and blockers. This module is pure: no process, network or
 * repository behind it, so fixtures can pin labels, outcomes and warnings.
 */

import type { MapGraph } from "./model.ts";
import type { Ticket, TicketType } from "./model.ts";
import { cleanText } from "./text.ts";

const TYPES: TicketType[] = ["research", "prototype", "grilling", "task"];

export const GRAPHQL = `query($owner:String!,$repo:String!,$n:Int!){
  repository(owner:$owner,name:$repo){
    issue(number:$n){
      number title state stateReason url
      subIssues(first:100){
        totalCount
        nodes{
          number title state stateReason url
          labels(first:20){totalCount nodes{name}}
          assignees(first:5){totalCount nodes{login}}
          blockedBy(first:30){totalCount nodes{number state}}
        }
      }
    }
  }
}`;

function typeOf(labels: string[]): TicketType | undefined {
  for (const label of labels) {
    const match = /^wayfinder:(.+)$/.exec(label);
    const type = match?.[1];
    if (type && (TYPES as string[]).includes(type)) return type as TicketType;
  }
  return undefined;
}

/** A collection as the GraphQL query asks for it: one page of nodes beside its total. */
export interface GithubCollection<T> {
  totalCount?: number;
  nodes: T[];
}

export interface GithubIssueNode {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  /** How GitHub closed it: `NOT_PLANNED` is a ticket closed without the work. */
  stateReason?: "COMPLETED" | "NOT_PLANNED" | "REOPENED" | null;
  url: string;
  labels: GithubCollection<{ name: string }>;
  assignees: GithubCollection<{ login: string }>;
  blockedBy: GithubCollection<{ number: number; state: "OPEN" | "CLOSED" }>;
}

export interface GithubMapIssue {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  stateReason?: "COMPLETED" | "NOT_PLANNED" | "REOPENED" | null;
  url: string;
  subIssues: GithubCollection<GithubIssueNode>;
}

export interface GithubPayload {
  data?: { repository?: { issue?: GithubMapIssue } };
  errors?: Array<{ message: string }>;
}

/**
 * How a closed ticket ended. GitHub's `stateReason` is the default, and the
 * `wayfinder:cancelled` label overrides it, so a ticket closed as completed by mistake
 * can still be marked as dropped without reopening it.
 */
function outcomeOf(node: { state: "OPEN" | "CLOSED"; stateReason?: string | null }, labels: string[] = []): "completed" | "dropped" | undefined {
  if (node.state !== "CLOSED") return undefined;
  if (labels.includes("wayfinder:cancelled")) return "dropped";
  return node.stateReason === "NOT_PLANNED" ? "dropped" : "completed";
}

/**
 * Fewer nodes than the collection's totalCount means GitHub returned a truncated page.
 * A payload without a total (older fixtures or partial responses) cannot tell, so it
 * adds no warning.
 */
function truncationWarning(scope: string, collection: string, returned: number, total: number | undefined): string | undefined {
  if (typeof total !== "number" || returned >= total) return undefined;
  return `${scope} ${collection} truncated: ${returned} of ${total} returned`;
}

/**
 * Turns one decoded GraphQL response into the map graph. Pure: no `gh`, repository
 * or network, so fixtures can pin labels, outcomes and warnings.
 */
export function parseGithubMap(payload: GithubPayload, mapNumber: number, remote: string): MapGraph {
  if (payload.errors?.length) throw new Error(payload.errors[0]!.message);
  const issue = payload.data?.repository?.issue;
  if (!issue) throw new Error(`issue #${mapNumber} not found in ${remote}`);

  const warnings: string[] = [];
  const tickets: Ticket[] = [];

  const subIssuesWarning = truncationWarning(`#${issue.number}`, "sub-issues", issue.subIssues.nodes.length, issue.subIssues.totalCount);
  if (subIssuesWarning) warnings.push(subIssuesWarning);

  for (const node of issue.subIssues.nodes) {
    for (const [collection, returned, total] of [
      ["labels", node.labels.nodes.length, node.labels.totalCount],
      ["assignees", node.assignees.nodes.length, node.assignees.totalCount],
      ["blockers", node.blockedBy.nodes.length, node.blockedBy.totalCount],
    ] as const) {
      const warning = truncationWarning(`#${node.number}`, collection, returned, total);
      if (warning) warnings.push(warning);
    }

    const labels = node.labels.nodes.map((label) => label.name);
    const type = typeOf(labels);
    if (!type) {
      warnings.push(`#${node.number} has no wayfinder:<type> label`);
      continue;
    }
    const outcome = outcomeOf(node, labels);
    tickets.push({
      id: `gh:${node.number}`,
      title: cleanText(node.title),
      type,
      status: node.state === "CLOSED" ? "closed" : "open",
      ...(outcome ? { outcome } : {}),
      ...(node.assignees.nodes[0]?.login ? { assignee: cleanText(node.assignees.nodes[0]!.login) } : {}),
      blockedBy: node.blockedBy.nodes.map((blocker) => `gh:${blocker.number}`),
      url: node.url,
    });
  }

  // The map is the root of the graph: it is the map card above the tickets and the only
  // card of its kind. Source warnings stay on the graph and reach the painting as view
  // input, separate from the ticket list.
  const mapOutcome = outcomeOf(issue);
  tickets.unshift({
    id: `gh:${issue.number}`,
    title: cleanText(issue.title),
    type: "map",
    status: issue.state === "CLOSED" ? "closed" : "open",
    ...(mapOutcome ? { outcome: mapOutcome } : {}),
    blockedBy: [],
    url: issue.url,
  });

  return {
    id: `gh:${issue.number}`,
    title: cleanText(issue.title),
    url: issue.url,
    tickets,
    warnings,
  };
}

/** The repository, map number and one GraphQL request, as the desktop loader runs them. */
export interface GithubQuery {
  owner: string;
  repo: string;
  mapNumber: number;
}

export function graphqlArgs(query: GithubQuery): string[] {
  return [
    "api",
    "graphql",
    "-f",
    `query=${GRAPHQL}`,
    "-f",
    `owner=${query.owner}`,
    "-f",
    `repo=${query.repo}`,
    "-F",
    `n=${query.mapNumber}`,
  ];
}
