/**
 * GitHub source (decisions in #4 and #5).
 *
 * The shared loader (`gui/core/github-loader.ts`) owns gh discovery, the ordered
 * repo/map/GraphQL commands, decoding and errors. This adapter only runs one command
 * through Bun's spawn and passes its output back.
 */

import type { MapGraph } from "../map.ts";
import {
  createGithubLoader,
  findGh,
  type GhCommand,
  type GhOutput,
  type GhPlatform,
  type GhRunner,
  type GithubLoader,
  type LoadOptions,
  type LoadedMap,
  type MapSource,
} from "../../gui/core/github-loader.ts";

export * from "../../gui/core/github.ts";
export type { MapSource } from "../../gui/core/github-loader.ts";

export type Loaded = LoadedMap;

function currentPlatform(): GhPlatform {
  if (process.platform === "win32") return "windows";
  if (process.platform === "darwin") return "macos";
  return "linux";
}

/** Runs one shared-loader command with Bun's spawn; no shell, so nothing needs quoting. */
const runProcess: GhRunner = async (command: GhCommand): Promise<GhOutput> => {
  let timedOut = false;
  try {
    const proc = Bun.spawn([command.program, ...command.args], {
      stdout: "pipe",
      stderr: "pipe",
      ...(command.cwd !== undefined ? { cwd: command.cwd } : {}),
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // the process may have exited between the timer firing and the kill
      }
    }, command.timeoutMs);
    try {
      const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      const status = typeof code === "number" ? code : undefined;
      return {
        ok: status === 0 && !timedOut,
        ...(status !== undefined ? { code: status } : {}),
        stdout: out,
        stderr: err,
        timedOut,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, stdout: "", stderr: "", error: message, timedOut };
  }
};

/** Finds a gh binary without loading a map. */
export async function resolveGh(run: GhRunner = runProcess, platform: GhPlatform = currentPlatform()): Promise<string | undefined> {
  try {
    return await findGh(run, platform);
  } catch {
    return undefined;
  }
}

/** The TUI's MapSource shape for loading a map from one directory. */
export function createGithubSource(run: GhRunner = runProcess, platform: GhPlatform = currentPlatform()): MapSource {
  const loader = createGithubLoader(run, platform);
  return {
    async load(directory: string): Promise<MapGraph> {
      return (await loader.load(directory)).graph;
    },
  };
}

let defaultLoader: GithubLoader | undefined;

export function loadGithubMap(cwd: string, options: LoadOptions = {}): Promise<Loaded> {
  defaultLoader ??= createGithubLoader(runProcess, currentPlatform());
  return defaultLoader.load(cwd, options);
}
