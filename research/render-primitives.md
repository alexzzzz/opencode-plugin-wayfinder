# Terminal rendering primitives available to a TUI plugin

> **Archive.** This note was written against `@opencode/plugin` 2.0.18, `@opentui/core` 0.5.12,
> Bun 1.4.2 and opencode 2.2.0. Its API details describe those versions, not the current package:
> consult the installed package types (for example `node_modules/@opentui/*` and
> `node_modules/@opencode/plugin`) for the API of the version you have installed.

Ticket: [#2](https://github.com/alexzzzz/opencode-plugin-wayfinder/issues/2). Answers what a TUI
plugin can draw inside a `session.panel` claim with `@opentui/core` through Solid JSX, and what
that allows for a 40-node dependency graph.

## What was read and what was run

Read, on this machine:

- `C:\Users\alexz\.config\opencode\node_modules\@opencode\plugin\package.json` — `@opencode/plugin`
  `2.0.18`.
- `C:\Users\alexz\.config\opencode\node_modules\@opencode\plugin\dist\tui\context.d.ts` — the TUI
  plugin context: slots, panel input, keymap, renderer.
- `C:\Users\alexz\.config\opencode\node_modules\@opentui\core` — `0.5.12`
  (`package.json`, line 6). Types and the bundled JS.
- `C:\Users\alexz\.config\opencode\node_modules\@opentui\solid` — JSX element catalogue and hooks.
- Installed plugins: `C:\Users\alexz\.config\opencode\plugins\zenproxy\tui.tsx`,
  `...\plugins\prompt-replacer\src\tui.tsx`, `...\prompt-replacer\src\persona-strip.tsx`,
  `...\zenproxy\rows.ts`.

Run, to check the behaviour the types only describe: `@opentui/core/testing` with Bun 1.4.2,
`createTestRenderer`, real `BoxRenderable` / `TextRenderable` / `TextNodeRenderable` /
`ScrollBoxRenderable` instances, `captureCharFrame()` / `captureSpans()` for the painted result and
`performance.now()` around `renderOnce()`. Scripts lived in the git-ignored `temp/` and are not
committed. The numbers in "Redraw cost" come from those runs.

The one thing that could not be run is the host itself: opencode 2.2.0 ships as a compiled
`opencode.exe` (`C:\Users\alexz\AppData\Roaming\npm\node_modules\@opencode\cli\bin\opencode.exe`),
so host-side slot code is not readable, and a TUI cannot be driven by a script here. Claims that
depend on host behaviour are marked **unverified** where they appear.

## 1. Primitives

The JSX layer is a catalogue of renderables, not an HTML-like surface
(`@opentui/solid/src/elements/catalogue.d.ts:31-53`):

```
box, text, input, select, textarea, ascii_font, tab_select, scrollbox,
code, diff, line_number, markdown, image,
span, strong, b, em, i, u, br, a
```

Each name maps 1:1 to a class in `@opentui/core/renderables` (`.../renderables/index.d.ts:1-25`).
There is no `frameBuffer` element in the catalogue, so raw pixel/cell drawing is not a JSX
primitive.

There are two ways to draw raw cells anyway:

1. **`renderBefore` / `renderAfter` on any renderable.** `RenderableOptions` accepts
   `renderBefore?: (this: T, buffer: OptimizedBuffer, deltaTime: number) => void` and
   `renderAfter` (`@opentui/core/Renderable.d.ts:72-73`). `OptimizedBuffer` is the cell surface:
   `setCell(x, y, char, fg, bg, attributes?)` (`buffer.d.ts:47`), plus
   `setCellWithAlphaBlending` (`:48`), `drawText` (`:49-54`), `fillRect` (`:55`), `drawBox` (`:68-84`),
   `drawGrid` (`:106-114`), `drawChar` (`:115`).
2. **`FrameBufferRenderable`**, a renderable that owns an `OptimizedBuffer`
   (`renderables/FrameBuffer.d.ts:4-15`: `frameBuffer: OptimizedBuffer`, `width`, `height`,
   `respectAlpha`). It is not in the JSX catalogue, but `extend({...})` registers a renderable as a
   JSX element (`@opentui/solid/src/elements/catalogue.d.ts:56-68`).

So the answer to "is there a raw cell surface" is **yes, through `renderBefore`/`renderAfter`**, and
it is the cheapest path measured (section 6). Two properties observed in the test renderer:

- The buffer passed to the hook is the whole screen buffer, and coordinates are **absolute screen
  cells**, not local to the renderable. A hook drawing at `(0, 0)` painted the top-left of the
  screen; at `this.screenX, this.screenY` it painted the renderable's own origin.
- The drawing is **not clipped to the renderable**. A cell written at `this.screenX + 40` from a
  10-wide box appeared on screen. A graph renderer must clip its own edges, or keep them inside the
  area it owns.

## 2. Measurement

What the panel gives you directly (`@opencode/plugin/dist/tui/context.d.ts:139-149`):

```ts
export interface PanelInput {
    readonly name: string;
    readonly sessionID: string;
    readonly width: number;
    readonly presentation: PanelPresentation; // "panel" | "fullscreen"
    readonly focused: boolean;
    readonly focus: () => void;
    readonly close: () => void;
    readonly toggleFullscreen: () => void;
}
```

Width is an input; **height is not**. Height comes from layout (`height="100%"`), then from the
renderable: `get width(): number` / `get height(): number` after a layout pass
(`Renderable.d.ts:207-210`), or `onSizeChange?: (this: T) => void` (`Renderable.d.ts:86`,
`:302-303`). Screen-wide numbers are on the renderer, which the plugin context exposes
(`context.d.ts:462`): `renderer.width` / `renderer.height` (`renderer.d.ts:247-248`) and
`terminalWidth` / `terminalHeight` (`:431-432`). Inside Solid, `useTerminalDimensions()` returns a
`{ width, height }` accessor and `onResize(cb)` subscribes (`@opentui/solid/src/elements/hooks.d.ts:4-8`).

**Text width.** There is no exported cell-width helper: a grep over `@opentui/core/*.d.ts` finds
`measureText` only in `lib/ascii.font.d.ts:489`, which measures FIGlet font art, not terminal cells.
`TextBuffer` has no width accessor either (`text-buffer.d.ts:37-41`, `:62-64`). The working method is
to lay the text out and read `width`: with `alignItems: "flex-start"` a `<text>` holding
`"hello 世界"` reported `width: 10, height: 1`, and the same content with `width: 5` and
`truncate: true` reported `width: 5`. Note that a text node in a stretch column reports the full
column width, not its content width — `alignItems` decides.

**Overflow.** `overflow` takes `"visible" | "hidden" | "scroll"`
(`lib/yoga.options.d.ts:13`, setter at `Renderable.d.ts:219-220`). Verified: a 10-row text column in
a `height: 3, overflow: "hidden"` box painted three rows and nothing below. Unstyled `box` content
is not clipped unless you ask.

## 3. Per-character styling

One `<text>` carries many independently styled runs. The styled units are `TextNodeRenderable`
children with `fg`, `bg`, `attributes`, `link` (`renderables/TextNode.d.ts:7-14`, `:72-83`), added to
a `TextRenderable` (`renderables/Text.d.ts:26`: `add(obj: TextNodeRenderable | StyledText | string, index?: number): number`).
Solid exposes them as `span`, `b`, `i`, `u`, `a`, `br` (`@opentui/solid/src/elements/catalogue.d.ts:7`),
which is what the installed zenproxy plugin uses for coloured runs
(`C:\Users\alexz\.config\opencode\plugins\zenproxy\tui.tsx:243-248`).

Verified: three spans `"AA"` red, `"BB"` green, `"CC"` blue inside one `TextRenderable` produced
three spans in `captureSpans()` with three distinct foregrounds and widths `2, 2, 2`. So a styled run
does **not** need its own renderable; it needs its own text node, which is a `BaseRenderable`, not a
`Renderable` — no yoga node, no frame buffer.

`StyledText`, the chunk list behind a text node, is also public: `stringToStyledText`, `t` template
tag and `fg()`/`bg()`/`bold()` chunk helpers (`lib/styled-text.d.ts:17-62`), and `attributes` are
built with `createTextAttributes({...})` (`utils.d.ts:1-9`), as zenproxy does
(`zenproxy/tui.tsx:1`, `:30`).

Quirk found while drawing: **cells under a box or a text are not cleared unless you ask.** In a
renderer where a `renderBefore` hook had filled the screen with `#`, a child box painted only its
border, its label painted only glyphs, and the `#` showed through the box interior and through the
spaces inside the label (`│task#0  │`). Adding `backgroundColor` to the box made its interior opaque
(`│task 0  │`). For a node label over an edge layer, set `backgroundColor` on the box **and** `bg` on
the text.

## 4. Events

**Mouse.** Every renderable accepts `onMouse`, `onMouseDown`, `onMouseUp`, `onMouseMove`, `onMouseDrag`,
`onMouseDragEnd`, `onMouseDrop`, `onMouseOver`, `onMouseOut`, `onMouseScroll`
(`Renderable.d.ts:74-84`). The event carries coordinates and the target:

```ts
export declare class MouseEvent {
    readonly type: MouseEventType; // "down" | "up" | "move" | "drag" | "drag-end" | "drop" | "over" | "out" | "scroll"
    readonly button: number;
    readonly x: number;
    readonly y: number;
    readonly scroll?: ScrollInfo; // { direction: "up"|"down"|"left"|"right"; delta: number }
    readonly target: Renderable | null;
    readonly currentTarget: Renderable | null;
    ...
}
```

(`renderer.d.ts:154-179`, `lib/parse.mouse.d.ts:1-5`.) Verified with `createMockMouse`: a click at
screen `(15, 7)` on a box at `left: 10, top: 5` fired `onMouseDown` with `x: 15, y: 7, button: 0`
and `target.id === "m-box"`; a wheel event fired `onMouseScroll` with
`scroll: { direction: "down", delta: 1 }`; `renderer.hitTest(15, 7)` returned that box's number.
Mouse dispatch required `renderer.start()` and `useMouse: true`; with the renderer merely
rendered-once, no event arrived.

**Focus.** `focus()`, `blur()`, `focused`, `focusable` exist on every renderable
(`Renderable.d.ts:164-179`), and the renderer tracks one focused renderable
(`renderer.focusRenderable` `:402`, `currentFocusedRenderable` `:398`, event
`CliRenderEvents.FOCUSED_RENDERABLE` `:205`). Verified: `nodes[3].focus()` made
`renderer.currentFocusedRenderable.id === "node-3"`; a click on node 5 moved focus there.

**Key routing.** The slot input carries `focused: boolean` and `focus: () => void`
(`context.d.ts:144-146`), and the slot doc says "The host owns its layout and input scope"
(`context.d.ts:138`). A plugin scopes keys with a keymap layer:

```ts
export interface KeymapLayer {
    readonly mode?: string;                                  // defaults to "base", "global" opts out
    readonly enabled?: boolean | (() => boolean);
    readonly target?: () => Renderable | null | undefined;    // "Limits the layer to a focused renderable."
    readonly priority?: number;
    readonly commands?: readonly KeymapCommand[];
    readonly bindings?: readonly string[];
}
```

(`context.d.ts:350-363`.) So the mechanism is: give the panel's root box a `ref`, call `input.focus()`
(or let a click focus it), and register `keymap.layer(() => ({ target: () => ref, commands: [...] }))`.
A command's `run` receives the `KeyEvent` (`context.d.ts:348`).

**Unverified:** whether a focused panel receives keys *before* the prompt in practice, and whether a
`target`ed layer suppresses the composer's own bindings or only adds to them. Both are host policy;
neither can be read from the type file nor exercised without running the TUI. What is verifiable is
that the layer's `target` gate keys off the same focus that `input.focus()` and `onMouseDown` drive.

## 5. Scroll

`ScrollBoxRenderable` is a real viewport container (`renderables/ScrollBox.d.ts:33-127`):
`scrollTop` / `scrollLeft` (get and set, `:69-72`), `scrollWidth` / `scrollHeight` (`:73-74`),
`scrollBy(delta, unit)` (`:80-83`), `scrollTo(position)` (`:85-88`),
`scrollChildIntoView(childId)` (`:84`), `viewportCulling` (`:124-125`), sticky scroll (`:65-68`), and
wheel handling in `onMouseEvent` (`:96`).

Verified: a 40x10 scrollbox with 100 one-row children reported `scrollHeight: 100`; one wheel-down
event moved `scrollTop` from 0 to 1; `scrollTo(42)` set it to 42. The offset is readable at any time,
so a graph can derive "which rows are on screen" from `scrollTop` plus `height`.

Nothing in the panel contract couples the claim to a scrollbox: it is an ordinary renderable, so it
works inside the claim like anywhere else. It also supports `focused` in JSX
(`@opentui/solid/src/types/elements.d.ts:69-73`), which gives keyboard scrolling through
`handleKeyPress` (`ScrollBox.d.ts:97`).

## 6. Redraw cost

`renderer.requestRender()` schedules a frame (`renderer.d.ts:418`); the loop is capped by
`targetFps` (default 30 in the test renderer; `:434-437`) and `setFrameCallback` runs per frame
(`:579`). A 300 ms run produced 9 frames. Each renderable render appends to the render list unless
layout invalidated it (`Renderable.d.ts:269-280`), and text is native (Zig) — the JS side only
rebuilds the text buffer when content changes.

Measured on this machine with Bun 1.4.2 and `createTestRenderer({ width: 120, height: 40 })`,
`renderOnce()` timed end to end, 30 samples unless noted (`median / p95`, ms):

| Scenario | Build | One update + frame | Destroy & rebuild all + frame |
| --- | --- | --- | --- |
| 400 separate `TextRenderable` nodes in a column | 19.3 | 0.50 / 0.73 | 11.7 / 18.1 (10 samples) |
| 400 `TextNodeRenderable` spans inside one `TextRenderable` | 1.8 | 0.83 / 2.21 | 1.56 / 2.25 (10 samples) |
| 40 node boxes + edges drawn by hand in `renderAfter` | — | 0.13 / 0.29 | 0.11 (resize + frame) |
| The sketch in section 8 (40 boxes + 40 edge runs, one title changed per frame) | — | 0.33–0.39 | — |

Reading: a full frame is cheap (well under a millisecond) as long as the tree is stable. What costs
is **rebuilding renderables** — 400 fresh text renderables cost ~12 ms per keypress, which is visible
at 30 fps. Rebuilding spans is ~7x cheaper, and drawing into the buffer is ~100x cheaper. The 400
text renderables' build time (19 ms) also matters if the graph is rebuilt on every source refresh.

Caveat: `renderOnce()` here writes to a memory-backed test stream
(`bufferedOutput: "memory"` in `testing.js`), so terminal write time is excluded. The comparison
between scenarios is valid; the absolute numbers are a floor.

## 7. Precedent in installed plugins

- `zenproxy` builds its sidebar from nested `<box>` + `<text>` + `<span>`
  (`zenproxy/tui.tsx:250-275`); its row model is plain data (`zenproxy/rows.ts:103-108`), including a
  hand-computed indent from character counts (`rows.ts:16-20`) because there is no width helper.
- `prompt-replacer` renders a single `<text>` line (`prompt-replacer/src/persona-strip.tsx:111-119`).
- No installed plugin draws boxes, borders, or anything beyond text lines. There is **no precedent**
  on this machine for a drawn graph; the panel slot, the bordered boxes and the raw cell surface are
  all unused so far.

The closest thing to a drawing precedent is `FrameBufferRenderable` and the `renderAfter` hook, both
used by `@opentui/core` itself (for example `TimeToFirstDraw`, `renderables/index.d.ts:22`), not by
any plugin here.

## 8. Sketch: 40-node grid inside a `session.panel` claim

Shape of the solution that the measurements support: layout the nodes as absolute boxes inside the
claim (flex-wrap cannot reserve the lanes an edge needs), and draw the edges as box-drawing
characters in the container's `renderBefore`, so they sit under the node boxes instead of over their
labels. `renderBefore` fires before the children; `renderAfter` fires after and paints over them.

The geometry below was run against `@opentui/core` in plain form (same classes the JSX compiles to,
per `@opentui/solid/src/elements/catalogue.d.ts:31-53`) and produced the expected grid with edges
between nodes at ~0.35 ms per frame. The JSX wrapper itself was not run, because it needs the
plugin's JSX pipeline.

```tsx
import { For, createSignal } from "solid-js"
import { type BoxRenderable, type OptimizedBuffer } from "@opentui/core"
import { usePlugin, type Plugin } from "@opencode/plugin/tui"

const CELL_W = 14
const CELL_H = 4
const NODE_W = 12
const NODE_H = 3
const NODES = 40

type Node = { id: number; title: string }

const nodeX = (i: number) => (i % 8) * CELL_W
const nodeY = (i: number) => Math.floor(i / 8) * CELL_H
/** Cell where an edge leaves or enters a node: middle of the box, one row under the border. */
const port = (i: number) => ({ x: nodeX(i) + Math.floor(NODE_W / 2), y: nodeY(i) + NODE_H })

export function GraphPanel(props: { width: number; focused: boolean; focus: () => void }) {
  const ctx = usePlugin()
  const [nodes] = createSignal<Node[]>(
    Array.from({ length: NODES }, (_, i) => ({ id: i, title: `wayfinder/${i}` })),
  )
  const [selected, setSelected] = createSignal(0)
  const [scrollTop, setScrollTop] = createSignal(0)
  let container: BoxRenderable | undefined

  // Lanes: every node gets a horizontal lane under it and a vertical drop to the next row.
  // Edges are drawn first, so node boxes cover whatever falls inside them.
  const drawEdges = (buffer: OptimizedBuffer) => {
    const origin = { x: container?.screenX ?? 0, y: container?.screenY ?? 0 }
    const fg = ctx.theme.text.muted
    const bg = ctx.theme.background.base
    const list = nodes()
    for (let i = 1; i < list.length; i++) {
      const from = port(0)
      const to = port(i)
      const y = Math.max(from.y, to.y) - 1
      for (let x = Math.min(from.x, to.x); x <= Math.max(from.x, to.x); x++) {
        buffer.setCell(origin.x + x, origin.y + y, "─", fg, bg)
      }
      for (let row = Math.min(from.y, to.y) - 1; row <= Math.max(from.y, to.y) - 1; row++) {
        buffer.setCell(origin.x + to.x, origin.y + row, "│", fg, bg)
      }
    }
  }

  ctx.keymap.layer(() => ({
    mode: "global",
    target: () => container,
    commands: [
      {
        id: "wayfinder.select-next",
        title: "Next ticket",
        run: () => setSelected((i) => (i + 1) % NODES),
      },
      {
        id: "wayfinder.open",
        title: "Open ticket",
        run: () => {
          const node = nodes()[selected()]
          ctx.ui.toast.show({ message: `open ${node.title}`, variant: "info" })
        },
      },
    ],
  }))

  return (
    <box
      ref={(el) => (container = el)}
      width="100%"
      height="100%"
      flexDirection="column"
      overflow="hidden"
      renderBefore={drawEdges}
      onMouseScroll={(event) => setScrollTop((top) => Math.max(0, top + (event.scroll?.delta ?? 0)))}
    >
      {/* one absolutely placed box per node; flex-wrap cannot reserve edge lanes */}
      <For each={nodes()}>
        {(node, i) => (
          <box
            position="absolute"
            left={nodeX(i())}
            top={nodeY(i()) - scrollTop()}
            width={NODE_W}
            height={NODE_H}
            border
            borderStyle="rounded"
            borderColor={selected() === i() && props.focused ? ctx.theme.text.base : ctx.theme.border.base}
            backgroundColor={ctx.theme.background.base}
            title={`n${node.id}`}
            titleAlignment="center"
            focusable
            flexDirection="column"
            onMouseDown={() => {
              props.focus()
              setSelected(i())
            }}
          >
            <text bg={ctx.theme.background.base} fg={ctx.theme.text.muted} height={1} flexShrink={0}>
              {node.title.slice(0, NODE_W - 2)}
            </text>
          </box>
        )}
      </For>
    </box>
  )
}

export default {
  id: "wayfinder.tui",
  setup(ctx) {
    const claim = ctx.ui.slot({
      // append, not replace: replacing the boundary would suppress every other contributor
      // whenever this plugin is enabled, including when the open panel is not ours.
      append: "session.panel",
      render: (input) =>
        input.name === "wayfinder" ? (
          <GraphPanel width={input.width} focused={input.focused} focus={input.focus} />
        ) : null,
    })
    // keymap.layer is owned by the calling component (context.d.ts:376), so the palette command
    // is registered from a slot render, the way zenproxy does it (zenproxy/tui.tsx:185-226).
    const command = ctx.ui.slot({
      append: "app",
      render: () => {
        ctx.keymap.layer(() => ({
          mode: "global",
          priority: 10,
          commands: [
            {
              id: "wayfinder.open-panel",
              title: "Wayfinder map",
              palette: true,
              run: () => ctx.ui.panel.open("wayfinder", { presentation: "panel" }),
            },
          ],
        }))
        return null
      },
    })

    return () => {
      claim()
      command()
    }
  },
} satisfies Plugin.Definition
```

Notes on the sketch, each of which the notes above back:

- `left` / `top` only place a box when `position="absolute"`. The `x` / `y` props are ignored for
  normal flow: a box with `x: 10, y: 5` painted at `(0, 0)`, while `position: "absolute", left: 10,
  top: 5` painted at `(10, 5)`.
- `width` / `height` on the claim are `"100%"`, so the claim fills whatever the host gives it. Use
  `input.width` only for column arithmetic, never for the box itself.
- `renderBefore` runs before children but its buffer is the screen buffer: add `container.screenX` /
  `screenY`, and clip rows against `container.height` yourself — the hook is not clipped.
- Edges drawn under boxes still show through a node's interior and through the spaces in its label
  unless the box has an explicit `backgroundColor` and the text a `bg`; both are set from
  `ctx.theme` (`@opencode/theme/dist/tui/types.d.ts:23-48`: `text.base`, `text.muted`,
  `background.base`, `border.base`).
- Theme tokens are already `RGBA` values, so `setCell` takes them directly; no colour conversion is
  needed between the JSX tree and the raw layer.
- Layers are owned by the component that registers them (`context.d.ts:376`), so the palette
  command is registered from a slot render rather than directly in `setup`; that is the pattern
  zenproxy uses (`zenproxy/tui.tsx:185-226`) and it keeps the cleanup (`command()`) symmetrical with
  the claim.

## Verdicts

- **Per-cell drawing: yes.** `renderBefore`/`renderAfter` give an `OptimizedBuffer` with
  `setCell(x, y, char, fg, bg, attributes)`; coordinates are absolute screen cells and drawing is not
  clipped. `FrameBufferRenderable` is the same surface as an object, addable to JSX through `extend`.
- **Per-character styling: yes, per text run, not per cell.** One `<text>` carries many `span` runs
  with their own `fg`/`bg`/`attributes`; each run is a light text-node, not a renderable.
- **Mouse: yes.** `onMouseDown` etc. deliver absolute `x`/`y`, `button`, `scroll`, and `target`, and
  `hitTest` confirms the hit; it needs the host's mouse enabled, which is the host's call.
- **Scroll: yes.** `ScrollBoxRenderable` scrolls by wheel or key, and `scrollTop` / `scrollHeight`
  are readable, so the viewport is knowable.
- **Redraw cost: fine for a stable tree.** A full frame of 40 boxes plus edges measured 0.13–0.39 ms;
  the cost is rebuilding renderables (~12 ms for 400 text renderables, ~1.6 ms for 400 spans), so
  keep the tree and mutate content.

## Not verified

- Whether `extend()` from a plugin bundle shares the catalogue instance the host renders from. The
  API exists (`catalogue.d.ts:56-68`); two copies of `@opentui/solid` would each have their own
  registry.

## What the host actually does (measured 2026-10-28, opencode 2.2.0)

Run against this repository's own map in a 226x32 pane, panel claim 113x32 at `screenX=113`.

- **`ctx.ui.panel.open()` needs a session route.** The host wrapper returns `false` when the route
  is `home` (the start screen) or when the plugin registry is inactive; the widened bundle shows
  `if (y.type !== "session") return !1`. From the start screen the command silently did nothing until
  the plugin learned to report it. Continuing a session (`opencode -s ses_...`) makes it succeed.
- **Slot claims do not re-render on signal changes.** A panel left the frame on "loading the map…"
  while the transcript kept streaming. Painting from `renderAfter` and calling
  `ctx.renderer.requestRender()` after a store change updates the frame; the buffer passed to
  `renderAfter` is screen-sized, so absolute `setCell(screenX + column, screenY + row, …)` lands
  where expected (measured `screen=226x32 box=113,0`, cells drawn from column 113).
- **`renderAfter` runs per frame, not per state change.** It also runs with a zero-sized box during
  layout, so guard on `width`/`height` before drawing.
- **Fullscreen remounts the claim.** `toggleFullscreen()` destroys and recreates the `session.panel`
  slot at the new width (measured: `width=113` → `width=226`, `screenX=0`). Component-local state
  resets on that remount; keep the selected ticket and the view mode in module scope.
- **Keys: `ctx.renderer.keyInput.on("keypress", …)`, not a targeted keymap layer.** A
  `keymap.layer` with `target: () => box` received nothing in the claim. The renderer stream delivers
  `KeyEvent` with `eventType`, `name`, `ctrl`/`meta`/`shift`/`super`, and `preventDefault()` /
  `stopPropagation()`; calling both keeps the composer from also receiving the key. zenproxy reads
  keys the same way (`plugins/zenproxy/tui.tsx:168-183`).
- **The panel box fills the claim.** `height="100%"` plus `flexGrow` from the host means the
  `renderAfter` `this.width`/`this.height` are the usable panel size, so no sizing input is needed.
- **`ctx.ui.panel.current()` is the open check.** It reports this plugin's active panel, which is
  what a key handler should gate on; `open()` returning `false` means "already open" or "no session
  route", never "failed after opening".

