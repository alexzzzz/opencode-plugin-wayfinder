/**
 * Checks registry publishing version selection without network, npm or SSH:
 * - an unpublished current version is kept;
 * - a published current version is bumped once by the requested kind;
 * - a bumped target that is already published is bumped again until free;
 * - invalid bump kinds and invalid versions are rejected;
 * - the guard refuses a chosen target that is still present in the registry.
 */

import { assertBumpKind, assertUnpublished, selectVersion } from "./version-selection.mjs";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const throws = (run: () => unknown): Error | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  return undefined;
};

// An unpublished current version is kept unchanged.
check(
  `an unpublished current version is kept (got ${selectVersion("1.2.3", "patch", ["1.2.2", "1.0.0"])})`,
  selectVersion("1.2.3", "patch", ["1.2.2", "1.0.0"]) === "1.2.3",
);
check(
  `an empty registry keeps the current version (got ${selectVersion("1.2.3", "minor", new Set())})`,
  selectVersion("1.2.3", "minor", new Set()) === "1.2.3",
);

// A published current version is bumped once by the requested kind.
check(
  `a published patch is bumped once (got ${selectVersion("1.2.3", "patch", ["1.2.3"])})`,
  selectVersion("1.2.3", "patch", ["1.2.3"]) === "1.2.4",
);
check(
  `a published minor is bumped once (got ${selectVersion("1.2.3", "minor", ["1.2.3"])})`,
  selectVersion("1.2.3", "minor", ["1.2.3"]) === "1.3.0",
);
check(
  `a published major is bumped once (got ${selectVersion("1.2.3", "major", ["1.2.3"])})`,
  selectVersion("1.2.3", "major", ["1.2.3"]) === "2.0.0",
);

// A bumped target that is already published is bumped again until free.
check(
  `a published next patch is bumped again (got ${selectVersion("1.2.3", "patch", ["1.2.3", "1.2.4"])})`,
  selectVersion("1.2.3", "patch", ["1.2.3", "1.2.4"]) === "1.2.5",
);
check(
  `a run of published patches is skipped (got ${selectVersion("1.2.3", "patch", ["1.2.3", "1.2.4", "1.2.5", "1.2.6"])})`,
  selectVersion("1.2.3", "patch", ["1.2.3", "1.2.4", "1.2.5", "1.2.6"]) === "1.2.7",
);
check(
  `a gap in published patches stops at the first free one (got ${selectVersion("1.2.3", "patch", ["1.2.3", "1.2.5"])})`,
  selectVersion("1.2.3", "patch", ["1.2.3", "1.2.5"]) === "1.2.4",
);
check(
  `a published next minor is bumped again (got ${selectVersion("1.2.3", "minor", ["1.2.3", "1.3.0"])})`,
  selectVersion("1.2.3", "minor", ["1.2.3", "1.3.0"]) === "1.4.0",
);
check(
  `a published next major is bumped again (got ${selectVersion("1.2.3", "major", ["1.2.3", "2.0.0", "3.0.0"])})`,
  selectVersion("1.2.3", "major", ["1.2.3", "2.0.0", "3.0.0"]) === "4.0.0",
);

// Invalid bump kinds and versions fail clearly.
const badBump = throws(() => selectVersion("1.2.3", "huge", []));
check(
  `an unknown bump kind is rejected (${badBump?.message ?? "no error"})`,
  badBump instanceof Error && /bump kind/u.test(badBump.message),
);
const badBumpGuard = throws(() => assertBumpKind("huge"));
check(
  `the publishing script's bump guard rejects an unknown kind (${badBumpGuard?.message ?? "no error"})`,
  badBumpGuard instanceof Error && /bump kind/u.test(badBumpGuard.message),
);
const badKindPublished = throws(() => selectVersion("1.2.3", "huge", ["1.2.3"]));
check(
  `an unknown bump kind is rejected even when the current version is published (${badKindPublished?.message ?? "no error"})`,
  badKindPublished instanceof Error && /bump kind/u.test(badKindPublished.message),
);
const badVersion = throws(() => selectVersion("1.2", "patch", []));
check(
  `a malformed current version is rejected (${badVersion?.message ?? "no error"})`,
  badVersion instanceof Error && /version/u.test(badVersion.message),
);
const prefixedVersion = throws(() => selectVersion("v1.2.3", "patch", []));
check(
  `a prefixed current version is rejected (${prefixedVersion?.message ?? "no error"})`,
  prefixedVersion instanceof Error && /version/u.test(prefixedVersion.message),
);

// The publishing script's guard refuses a chosen target still present in the registry.
const collision = throws(() => assertUnpublished("1.2.3", ["1.2.3"]));
check(
  `a chosen target still in the registry is refused (${collision?.message ?? "no error"})`,
  collision instanceof Error && /1\.2\.3/u.test(collision.message),
);
check(
  "a free chosen target passes the guard",
  assertUnpublished("1.2.3", ["1.2.2"]) === "1.2.3",
);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
