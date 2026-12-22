#!/usr/bin/env node
// Publishes the package in the current repository to the static npm registry on spb.
//
//   node scripts/publish-registry.mjs [patch|minor|major]
//
// The command snapshots package.json, picks the first version not already in the registry
// (bumping by the requested kind, default: patch), runs the repo check, packs the package,
// updates the packument and uploads the tarball and metadata over SSH/SCP.

import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assertBumpKind, selectVersion } from "./version-selection.mjs"

const REGISTRY_URL = (process.env.NPM_REGISTRY_URL ?? "https://npm.bunny-kingsnake.ts.net").replace(/\/$/, "")
const SSH_HOST = process.env.NPM_REGISTRY_SSH_HOST ?? "spb-ipv4"
const REMOTE_ROOT = "/srv/npm-registry"
const bump = process.argv[2] ?? "patch"

try {
  assertBumpKind(bump)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(2)
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

function quoteForCmd(value) {
  return /[\s"]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

function run(command, args, options = {}) {
  const useShell = process.platform === "win32" && command === "npm"
  const r = useShell
    ? spawnSync(`npm ${args.map(quoteForCmd).join(" ")}`, {
        stdio: options.capture ? "pipe" : "inherit",
        encoding: "utf8",
        shell: true,
        ...options,
      })
    : spawnSync(command, args, {
        stdio: options.capture ? "pipe" : "inherit",
        encoding: "utf8",
        ...options,
      })
  if (r.error) throw r.error
  if (r.status !== 0 && !options.allowFail) {
    throw new Error(`${command} ${args.join(" ")} exited with ${r.status}`)
  }
  return r
}

function fetchPackument(name) {
  const encoded = encodeURIComponent(name)
  return fetch(`${REGISTRY_URL}/${encoded}`, { signal: AbortSignal.timeout(15000) }).then(async (res) => {
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`registry returned ${res.status} for ${name}`)
    return res.json()
  })
}

function sha1Hex(buffer) {
  return createHash("sha1").update(buffer).digest("hex")
}

function sha512Base64(buffer) {
  return `sha512-${createHash("sha512").update(buffer).digest("base64")}`
}

function upload(source, remoteDest) {
  run("scp", ["-O", "-q", source, `${SSH_HOST}:${remoteDest}`])
}

const packageJsonPath = join(process.cwd(), "package.json")
if (!existsSync(packageJsonPath)) fail(`no package.json in ${process.cwd()}`)
const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"))
if (!pkg.name || !pkg.version) fail("package.json needs name and version")
const m = /^@([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._-]*)$/i.exec(pkg.name)
if (!m) fail(`package name must be scoped @scope/name, got "${pkg.name}"`)
const scope = `@${m[1]}`
const shortName = m[2]

const packageSnapshot = readFileSync(packageJsonPath)
const pluginTomlPath = join(process.cwd(), "gui", "plugin.toml")
const pluginTomlSnapshot = existsSync(pluginTomlPath) ? readFileSync(pluginTomlPath) : null
let packageChanged = false
let tempDir = null
let uploadedMetadata = false
let remotePrepared = false
let metadataTempRemote = null
let tarballTempRemote = null
let tarballFinalRemote = null
let tarballMoved = false

function restore() {
  if (!packageChanged) return
  writeFileSync(packageJsonPath, packageSnapshot)
  if (pluginTomlSnapshot) writeFileSync(pluginTomlPath, pluginTomlSnapshot)
}

try {
  const existing = await fetchPackument(pkg.name)
  const currentVersion = pkg.version
  const publishedVersions = Object.keys(existing?.versions ?? {})
  const version = selectVersion(currentVersion, bump, publishedVersions)

  if (version !== currentVersion) {
    pkg.version = version
    packageChanged = true
    writeFileSync(packageJsonPath, `${JSON.stringify(pkg, null, 2)}\n`)
    if (pluginTomlSnapshot) {
      const manifest = pluginTomlSnapshot.toString("utf8").replace(/^version\s*=\s*"[^"]*"/mu, `version = "${version}"`)
      writeFileSync(pluginTomlPath, manifest)
    }
    console.log(`${pkg.name}: ${currentVersion} is already published, bumped to ${version}`)
  }

  run("npm", ["run", "check", "--if-present"])

  tempDir = mkdtempSync(join(tmpdir(), `${shortName}-pack-`))
  run("npm", ["pack", "--pack-destination", tempDir, "--silent"])
  const packed = readdirSync(tempDir).filter((f) => f.endsWith(".tgz"))
  if (packed.length !== 1) throw new Error(`expected one packed tarball, got ${packed.join(", ")}`)
  const tarballPath = join(tempDir, packed[0])
  const tarballName = `${shortName}-${version}.tgz`
  const tarballLocal = join(tempDir, tarballName)
  renameSync(tarballPath, tarballLocal)
  const tarball = readFileSync(tarballLocal)

  const tarballUrl = `${REGISTRY_URL}/tarballs/${scope}/${shortName}/${tarballName}`
  const versionMeta = {
    ...pkg,
    _id: `${pkg.name}@${version}`,
    dist: {
      tarball: tarballUrl,
      shasum: sha1Hex(tarball),
      integrity: sha512Base64(tarball),
    },
  }
  const now = new Date().toISOString()
  const packument = existing ?? {
    _id: pkg.name,
    name: pkg.name,
    "dist-tags": {},
    versions: {},
    time: { created: now },
  }
  delete packument.readme
  packument.name = pkg.name
  packument._id = pkg.name
  packument["dist-tags"] = { ...(packument["dist-tags"] ?? {}), latest: version }
  packument.versions = { ...(packument.versions ?? {}), [version]: versionMeta }
  packument.time = { ...(packument.time ?? { created: now }), [version]: now, modified: now }
  packument.modified = now
  if (pkg.description) packument.description = pkg.description
  if (pkg.license) packument.license = pkg.license

  const metadataPath = join(tempDir, shortName)
  writeFileSync(metadataPath, `${JSON.stringify(packument)}\n`)
  const stamp = `${Date.now()}-${process.pid}`
  metadataTempRemote = `${REMOTE_ROOT}/.metadata-${shortName}-${stamp}.tmp`
  tarballTempRemote = `${REMOTE_ROOT}/.tarball-${shortName}-${stamp}.tmp`

  const remoteTarballDir = `${REMOTE_ROOT}/tarballs/${scope}/${shortName}`
  tarballFinalRemote = `${remoteTarballDir}/${tarballName}`
  const remoteMetadataDir = `${REMOTE_ROOT}/${scope}`
  const remoteMetadataFinal = `${remoteMetadataDir}/${shortName}`

  run("ssh", [SSH_HOST, `mkdir -p '${remoteMetadataDir}' '${remoteTarballDir}' && chmod 755 '${remoteMetadataDir}' '${remoteTarballDir}'`])
  remotePrepared = true
  upload(tarballLocal, tarballTempRemote)
  run("ssh", [SSH_HOST, `chmod 644 '${tarballTempRemote}' && mv -f '${tarballTempRemote}' '${tarballFinalRemote}'`])
  tarballMoved = true
  upload(metadataPath, metadataTempRemote)
  run("ssh", [SSH_HOST, `chmod 644 '${metadataTempRemote}' && mv -f '${metadataTempRemote}' '${remoteMetadataFinal}'`])
  uploadedMetadata = true

  console.log(`published ${pkg.name}@${version}`)
  console.log(`  ${tarballUrl}`)
  console.log(`  ${REGISTRY_URL}/${encodeURIComponent(pkg.name)}`)
} catch (error) {
  if (!uploadedMetadata) {
    restore()
    if (remotePrepared) {
      const cleanupPaths = [metadataTempRemote, tarballTempRemote]
      if (tarballMoved && tarballFinalRemote) cleanupPaths.push(tarballFinalRemote)
      const quoted = cleanupPaths.filter(Boolean).map((path) => `'${path}'`).join(" ")
      if (quoted) {
        try {
          const cleanup = run("ssh", [SSH_HOST, `rm -f ${quoted}`], { allowFail: true })
          if (cleanup.status !== 0) console.error(`warning: cleanup on ${SSH_HOST} exited with ${cleanup.status}`)
        } catch (cleanupError) {
          console.error(`warning: cleanup on ${SSH_HOST} failed: ${cleanupError.message}`)
        }
      }
    }
  }
  console.error(`publish failed: ${error.message}`)
  process.exit(1)
} finally {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true })
}
