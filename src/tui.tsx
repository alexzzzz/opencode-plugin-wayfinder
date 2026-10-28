/**
 * The plugin: one panel, one command, one key handler.
 *
 * Two host facts shape this file, both found by running it:
 * - the panel claim is sized by its content, so the box carries one spacer line
 *   per row and paints over them from `renderAfter`;
 * - slot claims do not pick up fine-grained signal updates, so the frame is built
 *   at paint time instead of being a reactive text tree.
 */

import { For, createRoot, createSignal } from "solid-js";
import type { KeyEvent, OptimizedBuffer, RGBA } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { frontierOf, layoutGraph, type Ticket } from "./layout.ts";
import type { MapGraph } from "./map.ts";
import { NO_PAN, beginGrab, dragTo, scrollPan, type Grab, type Pan } from "./pan.ts";
import { renderDetail, renderOverview } from "./render.ts";
import { loadGithubMap } from "./source/github.ts";

const NAME = "wayfinder";
const ID = "wayfinder.tui";
const REFRESH_MS = 30_000;

interface PanelInput {
  readonly name: string;
  readonly sessionID: string;
  readonly width: number;
  readonly presentation: "panel" | "fullscreen";
  readonly focused: boolean;
  readonly focus: () => void;
  readonly close: () => void;
  readonly toggleFullscreen: () => void;
}

interface Paintable {
  screenX: number;
  screenY: number;
  width: number;
  height: number;
}

interface Cell {
  ch: string;
  fg: RGBA;
  bg: RGBA;
}

const [snapshot, setSnapshot] = createRoot(() => createSignal<{ graph?: MapGraph; error?: string }>({}));
const [selected, setSelected] = createRoot(() => createSignal<string | undefined>(undefined));
const [view, setView] = createRoot(() => createSignal<"overview" | "detail">("overview"));
const [pan, setPan] = createRoot(() => createSignal<Pan>(NO_PAN));

let context: Plugin.Context | undefined;
let panelInput: PanelInput | undefined;
let inflight: Promise<void> | undefined;
let repaint: (() => void) | undefined;
let detachKeys: (() => void) | undefined;
let timerStarted = false;
let drag: Grab | undefined;

function cwd(): string {
  return (context?.location as { directory?: string } | undefined)?.directory ?? process.cwd();
}

async function refresh(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const { graph } = await loadGithubMap(cwd());
      setSnapshot({ graph });
      if (!selected() || !graph.tickets.some((ticket) => ticket.id === selected())) {
        setSelected([...frontierOf(graph.tickets)][0] ?? graph.tickets[0]?.id);
      }
    } catch (cause) {
      setSnapshot({ error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      inflight = undefined;
      repaint?.();
    }
  })();
  return inflight;
}

function tickets(): Ticket[] {
  return snapshot().graph?.tickets ?? [];
}

function currentId(): string | undefined {
  const id = selected();
  if (id && tickets().some((ticket) => ticket.id === id)) return id;
  return [...frontierOf(tickets())][0];
}

function move(delta: number) {
  const list = tickets();
  if (!list.length) return;
  const ids = layoutGraph(list, { nodeW: 1, nodeH: 1, rowGap: 1, colGap: 10 }).nodes.map((node) => node.id);
  const anchor = selected() ?? currentId() ?? ids[0]!;
  const index = Math.max(0, ids.indexOf(anchor));
  setSelected(ids[(index + delta + ids.length) % ids.length]);
  repaint?.();
}

function nextFrontier() {
  const ids = [...frontierOf(tickets())];
  if (!ids.length) return;
  const anchor = selected() ?? ids[0]!;
  const index = Math.max(0, ids.indexOf(anchor));
  setSelected(ids[(index + 1) % ids.length]);
  repaint?.();
}

function openSelected() {
  const ticket = tickets().find((entry) => entry.id === (selected() ?? currentId()));
  if (!ticket?.url) return;
  const command =
    process.platform === "win32"
      ? ["cmd", "/c", "start", "", ticket.url]
      : process.platform === "darwin"
        ? ["open", ticket.url]
        : ["xdg-open", ticket.url];
  try {
    Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
  } catch {
    // a browser that refuses to start is not worth a crash
  }
}

function closePanel() {
  panelInput = undefined;
  context?.ui.panel.close();
  repaint?.();
}

function handleKey(event: KeyEvent) {
  if (!panelInput) return;
  switch (String((event as { name?: string }).name ?? "")) {
    case "up":
    case "left":
      move(-1);
      return;
    case "down":
    case "right":
      move(1);
      return;
    case "tab":
      nextFrontier();
      return;
    case "return":
    case "enter":
      openSelected();
      return;
    case "f":
      setView((mode) => (mode === "overview" ? "detail" : "overview"));
      repaint?.();
      return;
    case "r":
      void refresh();
      return;
    case "q":
    case "escape":
      closePanel();
      return;
    default:
      return;
  }
}

function buildFrame(width: number, height: number): Cell[][] {
  const theme = context!.theme;
  const blank = (): Cell[][] =>
    Array.from({ length: height }, () =>
      Array.from({ length: width }, () => ({ ch: " ", fg: theme.text.muted, bg: theme.background.base })),
    );

  const graph = snapshot().graph;
  if (!graph) {
    const cells = blank();
    const line = snapshot().error ? `map error: ${snapshot().error}` : "loading the map…";
    for (let column = 0; column < Math.min(width, line.length); column++) {
      cells[1]![column] = { ch: line[column]!, fg: theme.text.muted, bg: theme.background.base };
    }
    return cells;
  }

  const options = { width, height, title: graph.title, selected: selected() ?? currentId() ?? "", panX: pan().x, panY: pan().y };
  const rendered = view() === "detail" ? renderDetail(graph.tickets, options) : renderOverview(graph.tickets, options);
  const rows = rendered.split("\n");
  return Array.from({ length: height }, (_, row) =>
    Array.from({ length: width }, (_, column) => ({
      ch: rows[row]?.[column] ?? " ",
      fg: theme.text.base,
      bg: theme.background.base,
    })),
  );
}

function Panel(props: { input: PanelInput; ctx: Plugin.Context; height: number }) {
  panelInput = props.input;

  // Panning is a grab: the drag start stores the offset, and every move adds the
  // distance travelled. The handlers sit on the spacer lines too, because a hit
  // test hits the topmost renderable, and those lines cover the panel.
  const mouse = {
    onMouseDown: (event: { x: number; y: number }) => {
      drag = beginGrab(pan(), event.x, event.y);
      props.input.focus();
    },
    onMouseDrag: (event: { x: number; y: number }) => {
      if (!drag) return;
      setPan(dragTo(drag, event.x, event.y));
      repaint?.();
    },
    onMouseUp: () => {
      drag = undefined;
    },
    onMouseScroll: (event: { scroll?: { delta: number } }) => {
      setPan((current) => scrollPan(current, event.scroll?.delta ?? 0));
      repaint?.();
    },
  };

  return (
    <box
      width="100%"
      height={props.height}
      focusable
      backgroundColor={props.ctx.theme.background.base}
      {...mouse}
      renderAfter={function (this: Paintable, buffer: OptimizedBuffer) {
        if (this.width <= 0 || this.height <= 0) return;
        const cells = buildFrame(this.width, this.height);
        for (let row = 0; row < cells.length; row++) {
          for (let column = 0; column < cells[row]!.length; column++) {
            const cell = cells[row]![column]!;
            buffer.setCell(this.screenX + column, this.screenY + row, cell.ch, cell.fg, cell.bg);
          }
        }
      }}
    >
      <For each={Array.from({ length: props.height }, () => " ")}>
        {(line) => <text {...mouse}>{line}</text>}
      </For>
    </box>
  );
}

export default {
  id: ID,
  setup(ctx) {
    context = ctx;
    const renderer = ctx.renderer as unknown as {
      width?: number;
      height?: number;
      requestRender?: () => void;
      keyInput?: { on?: (event: string, handler: (event: KeyEvent) => void) => void; off?: (event: string, handler: (event: KeyEvent) => void) => void };
    };
    repaint = () => {
      try {
        renderer.requestRender?.();
      } catch {
        // best effort
      }
    };

    renderer.keyInput?.on?.("keypress", handleKey);
    detachKeys = () => renderer.keyInput?.off?.("keypress", handleKey);

    if (!timerStarted) {
      timerStarted = true;
      const timer = setInterval(() => {
        if (panelInput) void refresh();
      }, REFRESH_MS);
      (timer as { unref?: () => void }).unref?.();
    }

    const panelHeight = Math.max(12, Math.min(30, (renderer.height ?? 32) - 2));

    const panel = ctx.ui.slot({
      append: "session.panel",
      render: (input) => (input.name === NAME ? <Panel input={input} ctx={ctx} height={panelHeight} /> : null),
    });

    const commands = ctx.ui.slot({
      append: "app",
      render: () => {
        ctx.keymap.layer(() => ({
          mode: "global",
          priority: 10,
          commands: [
            {
              id: "wayfinder.open-panel",
              title: "Wayfinder map",
              description: "Show this repository's wayfinder map as a graph",
              palette: true,
              slash: { name: "wayfinder" },
              run: () => {
                setPan(NO_PAN);
                const opened = ctx.ui.panel.open(NAME, { presentation: "panel" });
                if (!opened) {
                  ctx.ui.toast.show({ variant: "info", message: "Open a session first: the map lives in a session panel" });
                }
                void refresh();
                repaint?.();
              },
            },
          ],
        }));
        return null;
      },
    });

    return () => {
      panel();
      commands();
      detachKeys?.();
      detachKeys = undefined;
      context = undefined;
      panelInput = undefined;
    };
  },
} satisfies Plugin.Definition;
