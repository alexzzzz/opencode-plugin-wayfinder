/**
 * Desktop GitHub source.
 *
 * The TUI project loads the map with Bun's spawn; the desktop plugin has no Bun or
 * Node globals, so the same `gh` commands run through the host's supervised `Process`
 * service. Parsing stays in the shared pure module (`core/github.ts`).
 */

import { graphqlArgs, parseGithubMap, type GithubPayload } from "./core/github.ts";
import type { MapGraph } from "./core/model.ts";

const WINDOWS_PATHS = ["C:\\Program Files\\GitHub CLI\\gh.exe", "C:\\Program Files (x86)\\GitHub CLI\\gh.exe"];
const UNIX_PATHS = ["/usr/bin/gh", "/usr/local/bin/gh", "/opt/homebrew/bin/gh", "/snap/bin/gh"];

function errorLine(result: ProcessOutput): string {
  if (result.error) return result.error;
  const line = result.stderr.split(/\r?\n/).find((entry) => entry.trim().length > 0);
  if (line) return line.trim();
  if (result.timedOut) return "gh timed out";
  return `gh exited with ${result.code ?? "unknown status"}`;
}

export interface MapSource {
  load(directory: string): Promise<MapGraph>;
  /** Forgets the resolved gh binary, so a later refresh looks for it again. */
  reset(): void;
}

export function createGithubSource(process: ProcessService, platform: Platform): MapSource {
  let cachedGh: string | undefined;

  const runIn = (program: string, args: string[], directory?: string): Promise<ProcessOutput> =>
    process.RunAsync({ program, args, ...(directory ? { cwd: directory } : {}), timeout: 20 });

  const resolve = async (): Promise<string> => {
    if (cachedGh) return cachedGh;
    const candidates = ["gh", ...(platform === "windows" ? WINDOWS_PATHS : UNIX_PATHS)];
    for (const candidate of candidates) {
      const probe = await runIn(candidate, ["--version"]);
      if (probe.ok) {
        cachedGh = candidate;
        return candidate;
      }
    }
    throw new Error("gh CLI not found — install https://cli.github.com");
  };

  const exec = async (gh: string, args: string[], directory: string): Promise<string> => {
    const result = await runIn(gh, args, directory);
    if (!result.ok) throw new Error(errorLine(result));
    return result.stdout;
  };

  return {
    reset() {
      cachedGh = undefined;
    },
    async load(directory: string): Promise<MapGraph> {
      const gh = await resolve();
      try {
        const remote = (await exec(gh, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], directory)).trim();
        const [owner, repo] = remote.split("/");
        if (!owner || !repo) throw new Error(`cannot read the GitHub repository at ${directory}`);

        const listed = (
          await exec(
            gh,
            ["issue", "list", "--label", "wayfinder:map", "--state", "open", "--limit", "1", "--json", "number", "--jq", ".[0].number"],
            directory,
          )
        ).trim();
        const mapNumber = Number(listed);
        if (!Number.isFinite(mapNumber) || mapNumber <= 0) {
          throw new Error("no open issue labelled wayfinder:map in this repository");
        }

        const raw = await exec(gh, graphqlArgs({ owner, repo, mapNumber }), directory);
        let payload: GithubPayload;
        try {
          payload = JSON.parse(raw) as GithubPayload;
        } catch {
          throw new Error("gh returned an unreadable GraphQL response");
        }
        return parseGithubMap(payload, mapNumber, remote);
      } catch (cause) {
        // A binary that vanished or refused to start should be looked up again next time.
        if (cause instanceof Error && /not found|ENOENT|cannot find|os error 2/i.test(cause.message)) cachedGh = undefined;
        throw cause;
      }
    },
  };
}

