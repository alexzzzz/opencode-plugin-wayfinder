import { build } from "esbuild"

const external = ["@opencode/plugin", "@opencode/plugin/*", "@opentui/core", "@opentui/solid", "solid-js", "solid-js/*"]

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
    js: "// opencode-plugin-wayfinder",
  },
})

console.log("built dist/tui.js")
