/**
 * Offline checks for the shared GitHub CLI loader and both adapters: the TUI Bun
 * runner and the Desktop Process service. Fake executors record every command and
 * return scripted output, so command order, arguments, timeouts, decoding and error
 * mapping are exercised without `gh`, a repository or a network.
 */

import { GRAPHQL } from "../gui/core/github.ts";
import type { GhCommand, GhOutput, GhPlatform, GhRunner, MapSource } from "../gui/core/github-loader.ts";
import { createGithubSource as createDesktopSource } from "../gui/source.ts";
import { createGithubSource as createTuiSource } from "../src/source/github.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const DIR = "G:/repo";
const WINDOWS_FALLBACKS = ["C:\\Program Files\\GitHub CLI\\gh.exe", "C:\\Program Files (x86)\\GitHub CLI\\gh.exe"];
const UNIX_FALLBACKS = ["/usr/bin/gh", "/usr/local/bin/gh", "/opt/homebrew/bin/gh", "/snap/bin/gh"];
const REPO_ARGS = ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"];
const ISSUE_ARGS = ["issue", "list", "--label", "wayfinder:map", "--state", "open", "--limit", "1", "--json", "number", "--jq", ".[0].number"];
const GRAPHQL_ARGS = [
  "api",
  "graphql",
  "-f",
  `query=${GRAPHQL}`,
  "-f",
  "owner=acme",
  "-f",
  "repo=widgets",
  "-F",
  "n=7",
];
const TIMEOUT_MS = 20_000;

const payload = {
  data: {
    repository: {
      issue: {
        number: 7,
        title: "Map",
        state: "OPEN",
        stateReason: null,
        url: "https://github.com/acme/widgets/issues/7",
        subIssues: {
          totalCount: 1,
          nodes: [
            {
              number: 1,
              title: "First",
              state: "OPEN",
              stateReason: null,
              url: "https://github.com/acme/widgets/issues/1",
              labels: { totalCount: 1, nodes: [{ name: "wayfinder:task" }] },
              assignees: { totalCount: 0, nodes: [] },
              blockedBy: { totalCount: 0, nodes: [] },
            },
          ],
        },
      },
    },
  },
};
const PAYLOAD_RAW = JSON.stringify(payload);

interface RecordedCall {
  program: string;
  args: string[];
  cwd?: string;
  timeoutMs: number;
}

type Reply = Partial<GhOutput>;
type Responder = (program: string, args: string[], cwd?: string) => Reply | undefined;

const ok = (stdout: string): Reply => ({ ok: true, code: 0, stdout, stderr: "", timedOut: false });
const fail = (options: Reply = {}): Reply => ({ ok: false, stdout: "", stderr: "", timedOut: false, ...options });

function normalize(reply: Reply | undefined): GhOutput {
  const value = reply ?? fail({ error: "unexpected command" });
  const timedOut = value.timedOut ?? false;
  const code = value.code;
  const error = value.error;
  const ok = value.ok ?? (code === 0 && !timedOut && error === undefined);
  return {
    ok,
    ...(code !== undefined ? { code } : {}),
    stdout: value.stdout ?? "",
    stderr: value.stderr ?? "",
    ...(error !== undefined ? { error } : {}),
    timedOut,
  };
}

interface Harness {
  source: MapSource;
  calls: RecordedCall[];
}

const adapters: Array<{ name: string; make(platform: GhPlatform, respond: Responder): Harness }> = [
  {
    name: "TUI",
    make(platform, respond) {
      const calls: RecordedCall[] = [];
      const run: GhRunner = async (command: GhCommand): Promise<GhOutput> => {
        calls.push({
          program: command.program,
          args: [...command.args],
          ...(command.cwd !== undefined ? { cwd: command.cwd } : {}),
          timeoutMs: command.timeoutMs,
        });
        return normalize(respond(command.program, command.args, command.cwd));
      };
      return { source: createTuiSource(run, platform), calls };
    },
  },
  {
    name: "Desktop",
    make(platform, respond) {
      const calls: RecordedCall[] = [];
      const process = {
        async RunAsync(spec: { program: string; args: string[]; cwd?: string; timeout?: number }): Promise<GhOutput> {
          calls.push({
            program: spec.program,
            args: [...spec.args],
            ...(spec.cwd !== undefined ? { cwd: spec.cwd } : {}),
            timeoutMs: (spec.timeout ?? 0) * 1000,
          });
          return normalize(respond(spec.program, spec.args, spec.cwd));
        },
      };
      return { source: createDesktopSource(process, platform), calls };
    },
  },
];

async function errorOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "(did not throw)";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const argsAre = (call: RecordedCall | undefined, expected: string[]) => call !== undefined && same(call.args, expected);

const successResponder =
  (mapNumber = "7\n"): Responder =>
  (_program, args) => {
    if (args[0] === "--version") return ok("gh version 2.0.0\n");
    if (args[0] === "repo") return ok("acme/widgets\n");
    if (args[0] === "issue") return ok(mapNumber);
    if (args[0] === "api") return ok(PAYLOAD_RAW);
    return undefined;
  };

// Successful load: resolve gh, discover the repository, find the map issue, request GraphQL.
for (const adapter of adapters) {
  const tag = adapter.name;
  const { source, calls } = adapter.make("windows", successResponder());
  check(`${tag}: MapSource exposes load without reset`, typeof source.load === "function" && !("reset" in source));
  const graph = await source.load(DIR);
  check(
    `${tag}: a successful load returns the parsed map`,
    graph.id === "gh:7" && graph.title === "Map" && graph.tickets.length === 2 && graph.warnings.length === 0,
  );
  check(`${tag}: discovery probes gh --version once then runs three commands`, calls.length === 4);
  check(
    `${tag}: the first command is gh --version with no working directory`,
    calls[0]?.program === "gh" && argsAre(calls[0], ["--version"]) && calls[0]?.cwd === undefined,
  );
  check(`${tag}: repository discovery sends the repo view command in the directory`, calls[1]?.program === "gh" && argsAre(calls[1], REPO_ARGS) && calls[1]?.cwd === DIR);
  check(`${tag}: map discovery sends the issue list command in the directory`, calls[2]?.program === "gh" && argsAre(calls[2], ISSUE_ARGS) && calls[2]?.cwd === DIR);
  check(`${tag}: GraphQL sends the shared query and inputs in the directory`, calls[3]?.program === "gh" && argsAre(calls[3], GRAPHQL_ARGS) && calls[3]?.cwd === DIR);
  check(`${tag}: every gh command carries the same 20s timeout`, calls.every((call) => call.timeoutMs === TIMEOUT_MS));

  const cachedGraph = await source.load(DIR);
  check(
    `${tag}: the resolved gh binary is cached across loads`,
    cachedGraph.id === "gh:7" && calls.length === 7 && argsAre(calls[4], REPO_ARGS) && calls.slice(4).every((call) => call.program === "gh"),
  );
}

// gh absent on PATH: both platforms try their fallback paths and use the first that answers.
for (const adapter of adapters) {
  const tag = adapter.name;
  {
    const fallback = WINDOWS_FALLBACKS[0]!;
    const respond: Responder = (program, args) => {
      if (args[0] === "--version") return program === fallback ? ok("gh version 2.0.0\n") : fail({ error: "spawn gh ENOENT" });
      if (program !== fallback) return fail({ error: "unexpected program" });
      if (args[0] === "repo") return ok("acme/widgets\n");
      if (args[0] === "issue") return ok("7\n");
      if (args[0] === "api") return ok(PAYLOAD_RAW);
      return undefined;
    };
    const { source, calls } = adapter.make("windows", respond);
    const graph = await source.load(DIR);
    check(
      `${tag} (windows): a missing PATH gh falls back to the Program Files binary`,
      graph.id === "gh:7" &&
        calls[0]?.program === "gh" &&
        calls[1]?.program === fallback &&
        argsAre(calls[1], ["--version"]) &&
        calls.slice(2).every((call) => call.program === fallback) &&
        argsAre(calls[2], REPO_ARGS) &&
        argsAre(calls[3], ISSUE_ARGS) &&
        argsAre(calls[4], GRAPHQL_ARGS),
    );
  }
  {
    const fallback = UNIX_FALLBACKS[0]!;
    const respond: Responder = (program, args) => {
      if (args[0] === "--version") return program === fallback ? ok("gh version 2.0.0\n") : fail({ error: "spawn gh ENOENT" });
      if (program !== fallback) return fail({ error: "unexpected program" });
      if (args[0] === "repo") return ok("acme/widgets\n");
      if (args[0] === "issue") return ok("7\n");
      if (args[0] === "api") return ok(PAYLOAD_RAW);
      return undefined;
    };
    const { source, calls } = adapter.make("linux", respond);
    const graph = await source.load(DIR);
    check(
      `${tag} (unix): a missing PATH gh falls back to /usr/bin/gh`,
      graph.id === "gh:7" &&
        calls[0]?.program === "gh" &&
        calls[1]?.program === fallback &&
        argsAre(calls[1], ["--version"]) &&
        calls.slice(2).every((call) => call.program === fallback) &&
        argsAre(calls[2], REPO_ARGS) &&
        argsAre(calls[3], ISSUE_ARGS) &&
        argsAre(calls[4], GRAPHQL_ARGS),
    );
  }
  for (const [platform, expected] of [
    ["windows", ["gh", ...WINDOWS_FALLBACKS]],
    ["linux", ["gh", ...UNIX_FALLBACKS]],
  ] as const) {
    const { source, calls } = adapter.make(platform, () => fail({ error: "spawn ENOENT" }));
    const message = await errorOf(() => source.load(DIR));
    check(
      `${tag} (${platform}): when every candidate is missing the probes are the PATH command and fallback paths`,
      same(calls.map((call) => call.program), [...expected]) && calls.every((call, index) => index >= 0 && argsAre(call, ["--version"])),
    );
    check(
      `${tag} (${platform}): a missing gh reports the install hint`,
      message === "gh CLI not found — install https://cli.github.com",
    );
  }
}

// Missing open wayfinder:map issue stops before the GraphQL request.
for (const adapter of adapters) {
  const tag = adapter.name;
  const { source, calls } = adapter.make("linux", (_program, args) => {
    if (args[0] === "--version") return ok("gh version 2.0.0\n");
    if (args[0] === "repo") return ok("acme/widgets\n");
    if (args[0] === "issue") return ok("null\n");
    return undefined;
  });
  const message = await errorOf(() => source.load(DIR));
  check(
    `${tag}: a missing map issue reports the map-label error and does not call GraphQL`,
    message === "no open issue labelled wayfinder:map in this repository" &&
      calls.length === 3 &&
      calls.every((call) => call.args[0] !== "api"),
  );
}

// Unreadable GraphQL JSON is reported with the shared message.
for (const adapter of adapters) {
  const tag = adapter.name;
  const { source, calls } = adapter.make("linux", (_program, args) => {
    if (args[0] === "--version") return ok("gh version 2.0.0\n");
    if (args[0] === "repo") return ok("acme/widgets\n");
    if (args[0] === "issue") return ok("7\n");
    if (args[0] === "api") return ok("{not json");
    return undefined;
  });
  const message = await errorOf(() => source.load(DIR));
  check(
    `${tag}: malformed GraphQL JSON reports the unreadable-response error`,
    message === "gh returned an unreadable GraphQL response" && calls.length === 4 && argsAre(calls[3], GRAPHQL_ARGS),
  );
}

// Non-zero exit reports the first non-empty stderr line, or the exit status when stderr is blank.
for (const adapter of adapters) {
  const tag = adapter.name;
  for (const [reply, expected] of [
    [fail({ code: 1, stderr: "\n  HTTP 502: Bad Gateway  \nmore detail\n" }), "HTTP 502: Bad Gateway"],
    [fail({ code: 128, stderr: "\n\n" }), "gh exited with 128"],
  ] as const) {
    const { source } = adapter.make("linux", (_program, args) => {
      if (args[0] === "--version") return ok("gh version 2.0.0\n");
      if (args[0] === "repo") return ok("acme/widgets\n");
      if (args[0] === "issue") return ok("7\n");
      if (args[0] === "api") return reply;
      return undefined;
    });
    const message = await errorOf(() => source.load(DIR));
    check(`${tag}: non-zero exit maps to "${expected}" (got "${message}")`, message === expected);
  }
}

// Timeout wins over an earlier stderr warning line.
for (const adapter of adapters) {
  const tag = adapter.name;
  const { source, calls } = adapter.make("linux", (_program, args) => {
    if (args[0] === "--version") return ok("gh version 2.0.0\n");
    if (args[0] === "repo") return ok("acme/widgets\n");
    if (args[0] === "issue") return ok("7\n");
    if (args[0] === "api") return fail({ timedOut: true, stderr: "warning: slow token refresh\nupstream unavailable\n" });
    return undefined;
  });
  const message = await errorOf(() => source.load(DIR));
  check(`${tag}: timeout is reported as a timeout over stderr warning lines (got "${message}")`, message === "gh timed out");
  check(`${tag}: timeout still ran the GraphQL command with the shared timeout`, calls.length === 4 && calls[3]?.timeoutMs === TIMEOUT_MS);
}

// A gh binary that vanishes is forgotten, so the next load probes for it again and can use a fallback.
for (const adapter of adapters) {
  const tag = adapter.name;
  const platform: GhPlatform = "windows";
  const fallback = WINDOWS_FALLBACKS[0]!;
  let pathGhAvailable = true;
  const { source, calls } = adapter.make(platform, (program, args) => {
    if (args[0] === "--version") {
      if (program === "gh") return pathGhAvailable ? ok("gh version 2.0.0\n") : fail({ error: "spawn gh ENOENT" });
      if (program === fallback) return ok("gh version 2.0.0\n");
    }
    if (args[0] === "repo") return program === fallback ? ok("acme/widgets\n") : fail({ error: "spawn gh ENOENT" });
    if (args[0] === "issue") return ok("7\n");
    if (args[0] === "api") return ok(PAYLOAD_RAW);
    return undefined;
  });
  const firstError = await errorOf(() => source.load(DIR));
  check(`${tag}: a vanished gh binary surfaces its spawn error (got "${firstError}")`, firstError === "spawn gh ENOENT");
  pathGhAvailable = false;
  const graph = await source.load(DIR);
  check(
    `${tag}: after a vanished binary the next load rediscovers gh and uses the fallback`,
    graph.id === "gh:7" &&
      calls.length === 7 &&
      calls[2]?.program === "gh" &&
      argsAre(calls[2], ["--version"]) &&
      calls[3]?.program === fallback &&
      argsAre(calls[3], ["--version"]) &&
      calls.slice(4).every((call) => call.program === fallback) &&
      argsAre(calls[4], REPO_ARGS) &&
      argsAre(calls[5], ISSUE_ARGS) &&
      argsAre(calls[6], GRAPHQL_ARGS),
  );
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
