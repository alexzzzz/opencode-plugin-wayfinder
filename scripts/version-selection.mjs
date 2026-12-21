// Pure version selection for the registry publishing script.
//
// No filesystem, network or process access lives here: the publishing script and the
// verify check import the same functions.

export const BUMP_KINDS = Object.freeze(["patch", "minor", "major"]);

/**
 * @param {string} version
 * @returns {[number, number, number]}
 */
function parseVersion(version) {
  if (typeof version !== "string") {
    throw new TypeError(`invalid version "${String(version)}": expected major.minor.patch`);
  }
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (!match) throw new Error(`invalid version "${version}": expected major.minor.patch`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * @param {string} kind
 */
export function assertBumpKind(kind) {
  if (!BUMP_KINDS.includes(kind)) {
    throw new Error(`unknown bump kind "${String(kind)}"; expected patch, minor or major`);
  }
}

const BUMPS = Object.freeze({
  major: ([major]) => `${major + 1}.0.0`,
  minor: ([major, minor]) => `${major}.${minor + 1}.0`,
  patch: ([major, minor, patch]) => `${major}.${minor}.${patch + 1}`,
});

/**
 * Bumps a validated version by a validated kind.
 *
 * @param {string} version
 * @param {"patch" | "minor" | "major"} kind
 * @returns {string}
 */
function bumpVersion(version, kind) {
  return BUMPS[kind](parseVersion(version));
}

/**
 * @param {Iterable<string>} publishedVersions
 * @returns {Set<string>}
 */
function toVersionSet(publishedVersions) {
  if (publishedVersions instanceof Set) return new Set(publishedVersions);
  if (publishedVersions == null || typeof publishedVersions[Symbol.iterator] !== "function") {
    throw new TypeError("published versions must be an iterable of version strings");
  }
  return new Set(publishedVersions);
}

/**
 * Return the first version after zero or more bumps of `bumpKind` that is not already
 * published. An unpublished current version is kept unchanged.
 *
 * @param {string} currentVersion
 * @param {string} bumpKind
 * @param {Iterable<string>} publishedVersions
 * @returns {string}
 */
export function selectVersion(currentVersion, bumpKind, publishedVersions) {
  assertBumpKind(bumpKind);
  parseVersion(currentVersion);
  const published = toVersionSet(publishedVersions);
  let candidate = currentVersion;
  while (published.has(candidate)) candidate = bumpVersion(candidate, bumpKind);
  return assertUnpublished(candidate, published);
}

/**
 * Refuse a chosen target version that is still present in the registry.
 *
 * @param {string} version
 * @param {Iterable<string>} publishedVersions
 * @returns {string}
 */
export function assertUnpublished(version, publishedVersions) {
  parseVersion(version);
  const published = toVersionSet(publishedVersions);
  if (published.has(version)) {
    throw new Error(`version ${version} is already published; refusing to overwrite`);
  }
  return version;
}
