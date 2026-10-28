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

const GRAPHQL = `query($owner:String!,$repo:String!,$n:Int!){
  repository(owner:$owner,name:$repo){
    issue(number:$n){
      number title state url body
      subIssues(first:100){
        nodes{
          number title state url
          labels(first:20){nodes{name}}
          assignees(first:5){nodes{login}}
          blockedBy(first:30){nodes{number state}}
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

interface IssueNode {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  url: string;
  labels: { nodes: Array<{ name: string }> };
  assignees: { nodes: Array<{ login: string }> };
  blockedBy: { nodes: Array<{ number: number; state: "OPEN" | "CLOSED" }> };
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
  const payload = JSON.parse(raw) as {
    data?: { repository?: { issue?: { number: number; title: string; url: string; body: string; subIssues: { nodes: IssueNode[] } } } };
    errors?: Array<{ message: string }>;
  };
  if (payload.errors?.length) throw new Error(payload.errors[0]!.message);
  const issue = payload.data?.repository?.issue;
  if (!issue) throw new Error(`issue #${mapNumber} not found in ${remote}`);

  const warnings: string[] = [];
  const sections = parseSections(issue.body ?? "");
  const tickets: Ticket[] = [];

  for (const node of issue.subIssues.nodes) {
    const labels = node.labels.nodes.map((label) => label.name);
    const type = typeOf(labels);
    if (!type) {
      warnings.push(`#${node.number} has no wayfinder:<type> label`);
      continue;
    }
    if (node.state === "OPEN" && node.assignees.nodes.length === 0 && node.blockedBy.nodes.length === 0) {
      // frontier, nothing to note
    }
    tickets.push({
      id: `gh:${node.number}`,
      title: node.title,
      type,
      status: node.state === "CLOSED" ? "closed" : "open",
      ...(node.assignees.nodes[0]?.login ? { assignee: node.assignees.nodes[0]!.login } : {}),
      blockedBy: node.blockedBy.nodes.map((blocker) => `gh:${blocker.number}`),
      url: node.url,
    });
  }

  const graph: MapGraph = {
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

  return { graph, gh };
}
