/**
 * Desktop GitHub source.
 *
 * The shared loader (`core/github-loader.ts`) owns discovery, command order, decoding
 * and errors. This adapter only runs each command through the host's supervised
 * `Process` service and passes its output back.
 */

import { createGithubLoader, type GhOutput, type GhPlatform, type GhRunner, type MapSource } from "./core/github-loader.ts";

export type { MapSource };

/** The Process service surface this adapter needs; the host ProcessService satisfies it. */
export interface GithubProcess {
  RunAsync(spec: { program: string; args: string[]; cwd?: string; timeout?: number }): Promise<GhOutput>;
}

export function createGithubSource(process: GithubProcess, platform: GhPlatform): MapSource {
  const run: GhRunner = (command) =>
    process.RunAsync({
      program: command.program,
      args: command.args,
      ...(command.cwd !== undefined ? { cwd: command.cwd } : {}),
      timeout: command.timeoutMs / 1000,
    });
  const loader = createGithubLoader(run, platform);
  return {
    async load(directory: string) {
      return (await loader.load(directory)).graph;
    },
  };
}
