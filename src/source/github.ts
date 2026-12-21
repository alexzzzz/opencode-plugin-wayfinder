/**
 * GitHub source (decisions in #4 and #5).
 *
 * One `gh api graphql` request per refresh returns the map issue and every
 * sub-issue with its state, labels, assignee and blockers. The plugin never
 * touches a token: `gh` owns the keyring, so nothing secret lands in plugin
 * memory and a published copy inherits whatever `gh` the user already runs.
 */

import { join } from "node:path";
import { parseSections, bullets, type MapGraph } from "../map.ts";
import type { Ticket, TicketType } from "../layout.ts";

const TYPES: TicketType[] = ["research", "prototype", "grilling", "task"];

export const GRAPHQL = `query($owner:String!,$repo:String!,$n:Int!){
  repository(owner:$owner,name:$repo){
    issue(number:$n){
      number title state stateReason url body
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

export interface Loaded {
  graph: MapGraph;
  gh: string;
}

/** Runs a binary with an argument array; no shell, so nothing needs quoting. */
async function run(bin: string, args: string[], cwd: string, timeoutMs = 20_000): Promise<string> {
  const proc = Bun.spawn([bin, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (code !== 0) {
      const first = err.split(/\r?\n/).find((line) => line.trim().length > 0);
      throw new Error(first?.trim() || `gh exited with ${code}`);
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

const WINDOWS_PATHS = ["C:\\Program Files\\GitHub CLI\\gh.exe", "C:\\Program Files (x86)\\GitHub CLI\\gh.exe"];
const UNIX_PATHS = ["/usr/bin/gh", "/usr/local/bin/gh", "/opt/homebrew/bin/gh", "/snap/bin/gh"];

/** `gh` is off PATH on the author's machine, so PATH is only the first guess. */
export async function resolveGh(): Promise<string | undefined> {
  const exe = process.platform === "win32" ? "gh.exe" : "gh";
  const fromPath = (process.env.PATH ?? "")
    .split(process.platform === "win32" ? ";" : ":")
    .filter(Boolean)
    .map((dir) => join(dir, exe));
  const candidates = [...fromPath, ...(process.platform === "win32" ? WINDOWS_PATHS : UNIX_PATHS)];
  for (const candidate of candidates) {
    try {
      if (await Bun.file(candidate).exists()) return candidate;
    } catch {
      // an unreadable PATH entry is not a failure, keep looking
    }
  }
  return undefined;
}

function typeOf(labels: string[]): TicketType | undefined {
  for (const label of labels) {
    const match = /^wayfinder:(.+)$/.exec(label);
    const type = match?.[1];
    if (type && (TYPES as string[]).includes(type)) return type as TicketType;
  }
  return undefined;
}

export interface GithubIssueNode {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  /** How GitHub closed it: `NOT_PLANNED` is a ticket closed without the work. */
  stateReason?: "COMPLETED" | "NOT_PLANNED" | "REOPENED" | null;
  url: string;
  labels: { totalCount?: number; nodes: Array<{ name: string }> };
  assignees: { totalCount?: number; nodes: Array<{ login: string }> };
  blockedBy: { totalCount?: number; nodes: Array<{ number: number; state: "OPEN" | "CLOSED" }> };
}

export interface GithubMapIssue {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  stateReason?: "COMPLETED" | "NOT_PLANNED" | "REOPENED" | null;
  url: string;
  body: string;
  subIssues: { totalCount?: number; nodes: GithubIssueNode[] };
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
 * or network, so fixtures can pin labels, outcomes, sections and warnings.
 */
export function parseGithubMap(payload: GithubPayload, mapNumber: number, remote: string): MapGraph {
  if (payload.errors?.length) throw new Error(payload.errors[0]!.message);
  const issue = payload.data?.repository?.issue;
  if (!issue) throw new Error(`issue #${mapNumber} not found in ${remote}`);

  const warnings: string[] = [];
  const sections = parseSections(issue.body ?? "");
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
    if (node.state === "OPEN" && node.assignees.nodes.length === 0 && node.blockedBy.nodes.length === 0) {
      // frontier, nothing to note
    }
    const outcome = outcomeOf(node, labels);
    tickets.push({
      id: `gh:${node.number}`,
      title: node.title,
      type,
      status: node.state === "CLOSED" ? "closed" : "open",
      ...(outcome ? { outcome } : {}),
      ...(node.assignees.nodes[0]?.login ? { assignee: node.assignees.nodes[0]!.login } : {}),
      blockedBy: node.blockedBy.nodes.map((blocker) => `gh:${blocker.number}`),
      parent: `gh:${issue.number}`,
      url: node.url,
    });
  }

  // The map is the root of the graph: every ticket hangs off it, and it is the only
  // node without a parent. Source warnings ride on its ticket so the layout and the
  // frame show them; the graph keeps the same full list for diagnostics.
  const mapOutcome = outcomeOf(issue);
  tickets.unshift({
    id: `gh:${issue.number}`,
    title: issue.title,
    type: "map",
    status: issue.state === "CLOSED" ? "closed" : "open",
    ...(mapOutcome ? { outcome: mapOutcome } : {}),
    blockedBy: [],
    url: issue.url,
    warnings,
  });

  return {
    id: `gh:${issue.number}`,
    title: issue.title,
    destination: sections.get("destination") ?? "",
    notes: sections.get("notes") ?? "",
    decisions: bullets(sections.get("decisions so far")),
    fog: bullets(sections.get("not yet specified")),
    outOfScope: bullets(sections.get("out of scope")),
    origin: "github",
    url: issue.url,
    tickets,
    warnings,
  };
}

export async function loadGithubMap(cwd: string, options: { mapNumber?: number } = {}): Promise<Loaded> {
  const gh = await resolveGh();
  if (!gh) throw new Error("gh CLI not found — install https://cli.github.com");

  const remote = (await run(gh, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], cwd)).trim();
  const [owner, repo] = remote.split("/");
  if (!owner || !repo) throw new Error(`cannot read the GitHub repository at ${cwd}`);

  const mapNumber =
    options.mapNumber ??
    Number(
      (
        await run(gh, ["issue", "list", "--label", "wayfinder:map", "--state", "open", "--limit", "1", "--json", "number", "--jq", ".[0].number"], cwd)
      ).trim(),
    );
  if (!Number.isFinite(mapNumber) || mapNumber <= 0) throw new Error("no open issue labelled wayfinder:map in this repository");

  const raw = await run(gh, ["api", "graphql", "-f", `query=${GRAPHQL}`, "-f", `owner=${owner}`, "-f", `repo=${repo}`, "-F", `n=${mapNumber}`], cwd);
  const payload = JSON.parse(raw) as GithubPayload;
  const graph = parseGithubMap(payload, mapNumber, remote);

  return { graph, gh };
}
