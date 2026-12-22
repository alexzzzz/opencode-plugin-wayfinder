/**
 * Shared GitHub CLI load sequence, used by both the TUI and Desktop sources.
 *
 * This module owns gh discovery, the ordered repo/map/GraphQL commands, result
 * decoding and user-facing error mapping. Adapters only execute a command and pass
 * its output back, so the two halves cannot drift in commands, timeouts or errors.
 */

import { graphqlArgs, parseGithubMap, type GithubPayload } from "./github.ts";
import type { MapGraph } from "./model.ts";

/** One shared per-command timeout budget for both halves. */
export const GH_TIMEOUT_MS = 20_000;
export const GH_TIMEOUT_SECONDS = GH_TIMEOUT_MS / 1000;

/** Extra locations probed after `gh` on PATH, per platform. */
export const WINDOWS_GH_PATHS = ["C:\\Program Files\\GitHub CLI\\gh.exe", "C:\\Program Files (x86)\\GitHub CLI\\gh.exe"];
export const UNIX_GH_PATHS = ["/usr/bin/gh", "/usr/local/bin/gh", "/opt/homebrew/bin/gh", "/snap/bin/gh"];

export type GhPlatform = "windows" | "macos" | "linux" | "web";

/** The subset of ProcessOutput the shared loader needs. */
export interface GhOutput {
  ok: boolean;
  code?: number;
  stdout: string;
  stderr: string;
  error?: string;
  timedOut: boolean;
}

/** One command the loader asks an adapter to execute. */
export interface GhCommand {
  program: string;
  args: string[];
  cwd?: string;
  timeoutMs: number;
}

export type GhRunner = (command: GhCommand) => Promise<GhOutput>;

/** Loading a map from one repository directory, the shape both halves expose. */
export interface MapSource {
  load(directory: string): Promise<MapGraph>;
}

export interface LoadedMap {
  graph: MapGraph;
  gh: string;
}

export interface LoadOptions {
  mapNumber?: number;
}

export interface GithubLoader {
  load(directory: string, options?: LoadOptions): Promise<LoadedMap>;
}

const PROBE_ARGS = ["--version"];
const REPO_VIEW_ARGS = ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"];
const MAP_ISSUE_ARGS = ["issue", "list", "--label", "wayfinder:map", "--state", "open", "--limit", "1", "--json", "number", "--jq", ".[0].number"];

const VANISHED_GH = /not found|ENOENT|cannot find|os error 2/i;

export function ghCandidates(platform: GhPlatform): string[] {
  return ["gh", ...(platform === "windows" ? WINDOWS_GH_PATHS : UNIX_GH_PATHS)];
}

/**
 * Maps a failed process result to its user-facing message. A timeout wins over an
 * earlier stderr warning line, because the warning did not end the command.
 */
export function ghErrorMessage(result: GhOutput): string | undefined {
  if (result.timedOut) return "gh timed out";
  if (result.ok) return undefined;
  if (result.error) return result.error;
  const line = result.stderr.split(/\r?\n/).find((entry) => entry.trim().length > 0);
  if (line) return line.trim();
  return `gh exited with ${result.code ?? "unknown status"}`;
}

export interface GithubRemote {
  owner: string;
  repo: string;
}

/** Decodes `gh repo view` output into owner and repository names. */
export function decodeGithubRemote(stdout: string, directory: string): GithubRemote {
  const [owner, repo] = stdout.trim().split("/");
  if (!owner || !repo) throw new Error(`cannot read the GitHub repository at ${directory}`);
  return { owner, repo };
}

/** Decodes the open map issue number, rejecting an empty or non-positive answer. */
export function decodeMapNumber(stdout: string): number {
  const mapNumber = Number(stdout.trim());
  if (!Number.isFinite(mapNumber) || mapNumber <= 0) {
    throw new Error("no open issue labelled wayfinder:map in this repository");
  }
  return mapNumber;
}

/** Decodes one GraphQL response, treating malformed JSON as unreadable. */
export function decodeGraphqlResponse(stdout: string): GithubPayload {
  let payload: unknown;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new Error("gh returned an unreadable GraphQL response");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("gh returned an unreadable GraphQL response");
  }
  return payload as GithubPayload;
}

/** Probes candidates in order and returns the first one that runs `--version`. */
export async function findGh(run: GhRunner, platform: GhPlatform): Promise<string | undefined> {
  for (const candidate of ghCandidates(platform)) {
    let result: GhOutput;
    try {
      result = await run({ program: candidate, args: [...PROBE_ARGS], timeoutMs: GH_TIMEOUT_MS });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (VANISHED_GH.test(message)) continue;
      throw new Error(message);
    }
    if (result.timedOut) throw new Error(ghErrorMessage(result) ?? "gh timed out");
    if (result.ok) return candidate;
  }
  return undefined;
}

/**
 * Builds a loader around one adapter runner. The resolved binary is cached on this
 * loader; a command failing because that binary vanished clears the cache so the next
 * load probes again.
 */
export function createGithubLoader(run: GhRunner, platform: GhPlatform): GithubLoader {
  let cachedGh: string | undefined;

  const exec = async (gh: string, args: string[], directory: string): Promise<string> => {
    let result: GhOutput;
    try {
      result = await run({ program: gh, args, cwd: directory, timeoutMs: GH_TIMEOUT_MS });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (VANISHED_GH.test(message)) cachedGh = undefined;
      throw new Error(message);
    }
    const failure = ghErrorMessage(result);
    if (failure !== undefined) {
      if (VANISHED_GH.test([failure, result.error ?? "", result.stderr].join("\n"))) cachedGh = undefined;
      throw new Error(failure);
    }
    return result.stdout;
  };

  const resolveGh = async (): Promise<string> => {
    if (cachedGh) return cachedGh;
    const gh = await findGh(run, platform);
    if (!gh) throw new Error("gh CLI not found — install https://cli.github.com");
    cachedGh = gh;
    return gh;
  };

  return {
    async load(directory: string, options: LoadOptions = {}): Promise<LoadedMap> {
      const gh = await resolveGh();
      const remote = (await exec(gh, [...REPO_VIEW_ARGS], directory)).trim();
      const { owner, repo } = decodeGithubRemote(remote, directory);

      const mapNumber = options.mapNumber ?? decodeMapNumber(await exec(gh, [...MAP_ISSUE_ARGS], directory));

      const raw = await exec(gh, graphqlArgs({ owner, repo, mapNumber }), directory);
      const graph = parseGithubMap(decodeGraphqlResponse(raw), mapNumber, remote);
      return { graph, gh };
    },
  };
}
