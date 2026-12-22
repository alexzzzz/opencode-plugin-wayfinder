/**
 * Packaging checks without installing or publishing:
 * - the package manifest version matches the GUI plugin manifest;
 * - the TUI and GUI exports point at packaged sources and build outputs;
 * - the lockfile workspace matches the manifest and resolves `@opencode/plugin`;
 * - no generated declaration files live under the Desktop source tree.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

type Manifest = {
  version: string;
  exports: Record<string, unknown>;
  files: string[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

type LockPackage = [string, string, Record<string, unknown>?, string?];
type Lockfile = {
  workspaces?: Record<
    string,
    {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    }
  >;
  packages?: Record<string, LockPackage>;
};

const rootPath = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Manifest;
const toml = readFileSync(new URL("../gui/plugin.toml", import.meta.url), "utf8");
const manifestField = (name: string) => new RegExp(`^${name}\\s*=\\s*"([^"]+)"`, "mu").exec(toml)?.[1];

// Manifest alignment.
const guiVersion = manifestField("version");
check(
  `the GUI manifest version matches package.json (got ${guiVersion ?? "missing"} vs ${pkg.version})`,
  guiVersion === pkg.version,
);
const guiEntry = manifestField("entry");
check(
  `the GUI manifest entry is a packaged file under gui/ (got ${guiEntry ?? "missing"})`,
  typeof guiEntry === "string" && existsSync(join(rootPath, "gui", guiEntry)),
);

// Package exports.
const tuiExport = pkg.exports?.["./tui"];
const tuiImport = typeof tuiExport === "object" && tuiExport !== null ? (tuiExport as Record<string, unknown>).import : undefined;
const tuiTypes = typeof tuiExport === "object" && tuiExport !== null ? (tuiExport as Record<string, unknown>).types : undefined;
check(
  `the ./tui export imports the bundled TUI entry (got ${String(tuiImport)})`,
  tuiImport === "./dist/tui.js",
);
check(
  `the ./tui export types point at the emitted declaration (got ${String(tuiTypes)})`,
  typeof tuiTypes === "string" && tuiTypes.startsWith("./dist/") && tuiTypes.endsWith(".d.ts"),
);
const serverExport = pkg.exports?.["./server"];
const serverImport = typeof serverExport === "object" && serverExport !== null ? (serverExport as Record<string, unknown>).import : undefined;
const serverTypes = typeof serverExport === "object" && serverExport !== null ? (serverExport as Record<string, unknown>).types : undefined;
check(
  `the ./server export imports the bundled no-op server entry (got ${String(serverImport)})`,
  serverImport === "./dist/server.js",
);
check(
  `the ./server export types point at the emitted declaration (got ${String(serverTypes)})`,
  typeof serverTypes === "string" && serverTypes.startsWith("./dist/") && serverTypes.endsWith(".d.ts"),
);
check(
  `the ./gui-experimental export points at the GUI manifest (got ${String(pkg.exports?.["./gui-experimental"])})`,
  pkg.exports?.["./gui-experimental"] === "./gui/plugin.toml",
);
check(
  "the published files include dist and gui",
  pkg.files.includes("dist") && pkg.files.includes("gui"),
);

// Lockfile alignment and resolution.
const lock = Bun.JSONC.parse(readFileSync(new URL("../bun.lock", import.meta.url), "utf8")) as Lockfile;
const workspace = lock.workspaces?.[""];
const declaredPlugin = pkg.dependencies?.["@opencode/plugin"];
check(`package.json declares @opencode/plugin (got ${declaredPlugin ?? "missing"})`, typeof declaredPlugin === "string");

const sameDependencies = (section: "dependencies" | "devDependencies" | "peerDependencies") => {
  const manifest = Object.entries(pkg[section] ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const locked = Object.entries(workspace?.[section] ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return manifest.length === locked.length && manifest.every(([name, range], index) => locked[index]?.[0] === name && locked[index]?.[1] === range);
};
check(
  `the lockfile workspace dependencies match package.json (@opencode/plugin locked at ${workspace?.dependencies?.["@opencode/plugin"] ?? "missing"})`,
  workspace?.dependencies?.["@opencode/plugin"] === declaredPlugin && sameDependencies("dependencies"),
);
check("the lockfile workspace devDependencies match package.json", sameDependencies("devDependencies"));
check("the lockfile workspace peerDependencies match package.json", sameDependencies("peerDependencies"));

const pluginEntry = lock.packages?.["@opencode/plugin"];
const resolvedPlugin = pluginEntry?.[0];
check(
  `the lockfile resolves @opencode/plugin@${String(declaredPlugin)} (got ${resolvedPlugin ?? "missing"})`,
  typeof declaredPlugin === "string" && resolvedPlugin === `@opencode/plugin@${declaredPlugin}`,
);
const missingDirect = [
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.devDependencies ?? {}),
].filter((name) => !lock.packages?.[name]?.[0]?.startsWith(`${name}@`));
check(
  `the lockfile has entries for every direct dependency${missingDirect.length ? ` (missing ${missingDirect.join(", ")})` : ""}`,
  missingDirect.length === 0,
);

// Desktop source hygiene.
const declarations: string[] = [];
const walk = (directory: string) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (/\.d\.(?:ts|mts|cts)$/u.test(entry.name)) {
      declarations.push(relative(rootPath, full).replaceAll("\\", "/"));
    }
  }
};
walk(join(rootPath, "gui"));
check(
  `no declaration files exist under Desktop sources${declarations.length ? ` (found ${declarations.join(", ")})` : ""}`,
  declarations.length === 0,
);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
