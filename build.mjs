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
