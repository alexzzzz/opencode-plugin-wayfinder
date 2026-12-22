import { rmSync } from "node:fs"
import { build } from "esbuild"

const external = ["@opencode/plugin", "@opencode/plugin/*", "@opentui/core", "@opentui/solid", "solid-js", "solid-js/*"]

rmSync("dist", { recursive: true, force: true })

await build({
  entryPoints: ["src/tui.tsx"],
  outfile: "dist/tui.js",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  jsx: "automatic",
  jsxImportSource: "@opentui/solid",
  external,
  banner: {
    js: "// @alexzzzz/opencode-wayfinder-plugin",
  },
})

console.log("built dist/tui.js")

// The no-op server entry lets the server list the package for updates. Build it
// with the same externals, then load it so a broken server entry fails here.
await build({
  entryPoints: ["src/server.ts"],
  outfile: "dist/server.js",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  external,
  banner: {
    js: "// @alexzzzz/opencode-wayfinder-plugin",
  },
})

const server = await import(new URL("./dist/server.js", import.meta.url).href)
if (server.default?.id === undefined || typeof server.default.setup !== "function") {
  throw new Error("dist/server.js loaded without a plugin definition; the bundle is not loadable by the host")
}
console.log("built dist/server.js")
