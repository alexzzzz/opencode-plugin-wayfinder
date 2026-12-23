/**
 * Checks the pre-push auto-publish hook against throwaway repositories and bare remotes:
 * - an untracked file under each packaged source path refuses the push before the publisher runs, naming it;
 * - a gitignored file under a packaged path outside publishGenerated is still refused;
 * - gitignored generated distribution files under publishGenerated are allowed;
 * - a committed tree with an untracked file outside packaged paths reaches the publisher and pushes;
 * - a clean committed tree reaches the publisher and pushes.
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const sourceRoot = fileURLToPath(new URL("..", import.meta.url));
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };

const git = (cwd: string, args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  return {
    status: result.status ?? -1,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    stdout: result.stdout ?? "",
  };
};

const mustGit = (cwd: string, args: string[]) => {
  const result = git(cwd, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.output.trim()}`);
  }
  return result.stdout.trim();
};

type Fixture = {
  root: string;
  repo: string;
  remote: string;
  cleanup: () => void;
};

const createFixture = (): Fixture => {
  const root = mkdtempSync(join(tmpdir(), "wayfinder-pre-push-"));
  const remote = join(root, "remote.git");
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(repo, ".githooks"), { recursive: true });
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "gui"), { recursive: true });

  mustGit(root, ["init", "--bare", "-q", remote]);
  mustGit(repo, ["init", "-q", "-b", "main"]);
  mustGit(repo, ["config", "user.name", "Wayfinder Test"]);
  mustGit(repo, ["config", "user.email", "wayfinder-test@example.invalid"]);
  mustGit(repo, ["config", "core.hooksPath", ".githooks"]);
  mustGit(repo, ["remote", "add", "origin", remote]);

  copyFileSync(join(sourceRoot, ".githooks", "pre-push"), join(repo, ".githooks", "pre-push"));
  copyFileSync(join(sourceRoot, ".githooks", "pre-push.mjs"), join(repo, ".githooks", "pre-push.mjs"));

  writeFileSync(
    join(repo, "package.json"),
    `${JSON.stringify(
      {
        name: "@wayfinder-test/hook-fixture",
        version: "1.0.0",
        files: ["dist", "src", "gui", "README.md"],
        publishGenerated: ["dist"],
        scripts: { "publish:registry": "node scripts/publish-registry.mjs" },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(repo, ".gitignore"), "dist/\n*.log\n");
  writeFileSync(join(repo, "src", "main.ts"), "export {};\n");
  writeFileSync(join(repo, "gui", "plugin.toml"), 'version = "1.0.0"\n');
  writeFileSync(
    join(repo, "scripts", "publish-registry.mjs"),
    'import { writeFileSync } from "node:fs";\nwriteFileSync(".publish-ran", "called\\n");\n',
  );
  mustGit(repo, ["add", "-A"]);
  mustGit(repo, ["commit", "-q", "-m", "initial"]);

  return {
    root,
    repo,
    remote,
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  };
};

const remoteMain = (fixture: Fixture): string =>
  mustGit(fixture.repo, ["ls-remote", "--heads", "origin", "main"]);

const push = (fixture: Fixture) => git(fixture.repo, ["push", "origin", "main"]);

const writeRepoFile = (fixture: Fixture, relativePath: string, content: string) => {
  const fullPath = join(fixture.repo, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
};

// Untracked files under each packaged source path refuse the push before publish.
for (const [label, relativePath, content] of [
  ["source", "src/untracked.ts", "export const untracked = true;\n"],
  ["GUI", "gui/untracked.ts", "export {};\n"],
] as const) {
  const fixture = createFixture();
  try {
    writeRepoFile(fixture, relativePath, content);
    const result = push(fixture);
    check(
      `an untracked ${label} file refuses the push to main (got status ${result.status})`,
      result.status !== 0,
    );
    check(
      `the refusal names the untracked ${label} path ${relativePath}`,
      result.output.includes(relativePath),
    );
    check(
      `no publisher runs for an untracked ${label} file`,
      !existsSync(join(fixture.repo, ".publish-ran")),
    );
    check(`nothing reaches the remote for an untracked ${label} file`, remoteMain(fixture) === "");
  } finally {
    fixture.cleanup();
  }
}

// A gitignored file under a packaged path outside publishGenerated is still packed by npm, so the hook refuses it.
{
  const fixture = createFixture();
  try {
    writeRepoFile(fixture, "src/generated.log", "ignored by git but packed\n");
    const result = push(fixture);
    check(
      `a gitignored untracked source file refuses the push to main (got status ${result.status})`,
      result.status !== 0,
    );
    check(
      "the refusal names the gitignored source path",
      result.output.includes("src/generated.log"),
    );
    check(
      "no publisher runs for a gitignored source file",
      !existsSync(join(fixture.repo, ".publish-ran")),
    );
  } finally {
    fixture.cleanup();
  }
}

// Gitignored generated distribution files are rebuilt by the publish check, so the hook allows them.
{
  const fixture = createFixture();
  try {
    const head = mustGit(fixture.repo, ["rev-parse", "HEAD"]);
    writeRepoFile(fixture, "dist/tui.js", "console.log('generated');\n");
    writeRepoFile(fixture, "dist/generated log.log", "ignored generated output\n");
    const result = push(fixture);
    check(
      `ignored generated distribution files push main (got status ${result.status})`,
      result.status === 0,
    );
    check(
      "ignored generated distribution files reach the publisher",
      existsSync(join(fixture.repo, ".publish-ran")),
    );
    check(
      "the bare remote receives main with ignored generated distribution files",
      remoteMain(fixture).startsWith(`${head}\trefs/heads/main`),
    );
  } finally {
    fixture.cleanup();
  }
}

// A clean committed tree reaches the publisher and pushes to the bare remote.
{
  const fixture = createFixture();
  try {
    const head = mustGit(fixture.repo, ["rev-parse", "HEAD"]);
    const result = push(fixture);
    check(`a clean committed tree pushes main (got status ${result.status})`, result.status === 0);
    check(
      "a clean committed tree reaches the publisher",
      existsSync(join(fixture.repo, ".publish-ran")),
    );
    check(
      "the bare remote receives the pushed main commit",
      remoteMain(fixture).startsWith(`${head}\trefs/heads/main`),
    );
  } finally {
    fixture.cleanup();
  }
}

// An untracked file outside packaged paths is not packed, so the push still reaches the publisher.
{
  const fixture = createFixture();
  try {
    writeRepoFile(fixture, "notes.txt", "not packed\n");
    const result = push(fixture);
    check(
      `an untracked file outside packaged paths still pushes main (got status ${result.status})`,
      result.status === 0,
    );
    check(
      "an untracked file outside packaged paths still reaches the publisher",
      existsSync(join(fixture.repo, ".publish-ran")),
    );
  } finally {
    fixture.cleanup();
  }
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
