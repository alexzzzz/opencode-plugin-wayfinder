/**
 * The plugin: one panel, one command, one key layer.
 *
 * The panel paints the frame buffer from `renderAfter` rather than building a Solid text tree, and
 * reads keys from the renderer's key stream rather than a targeted keymap layer. Both are
 * consequences of how the host treats slot claims; see "What the host actually does" in
 * research/render-primitives.md for the measurements behind them.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { createRoot, createSignal } from "solid-js";
import type { KeyEvent, OptimizedBuffer, RGBA } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { frontierOf, layoutGraph, type Ticket } from "./layout.ts";
import type { MapGraph } from "./map.ts";
import { renderDetail, renderOverview } from "./render.ts";
import { loadGithubMap } from "./source/github.ts";

const NAME = "wayfinder";
const ID = "wayfinder.tui";
const REFRESH_MS = 30_000;
const DEBUG = Boolean(process.env["WAYFINDER_DEBUG"]);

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

interface Snapshot {
  graph?: MapGraph;
  error?: string;
  cwd?: string;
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

// Panel state lives in the module, not in the component: `f` switches the claim
// to fullscreen, which remounts the component and would otherwise reset the view.
const [snapshot, setSnapshot] = createRoot(() => createSignal<Snapshot>({}));
const [selected, setSelected] = createRoot(() => createSignal<string>());
const [view, setView] = createRoot(() => createSignal<"overview" | "detail">("overview"));

let context: Plugin.Context | undefined;
let panelInput: PanelInput | undefined;
let inflight: Promise<void> | undefined;
let repaint: (() => void) | undefined;
let timerStarted = false;
let detachKeys: (() => void) | undefined;

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function appendLog(line: string) {
  if (!DEBUG) return;
  try {
    const dir = `${process.cwd()}/temp`;
    mkdirSync(dir, { recursive: true });
    appendFileSync(`${dir}/wayfinder.log`, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // logging must never take the panel down
  }
}

function directory(): string {
  return (context?.location as { directory?: string } | undefined)?.directory ?? process.cwd();
}

function tickets(): Ticket[] {
  return snapshot().graph?.tickets ?? [];
}

function panelShowing(): boolean {
  return context?.ui.panel.current()?.name === NAME;
}

function currentId(): string | undefined {
  const list = tickets();
  const id = selected();
  if (id && list.some((ticket) => ticket.id === id)) return id;
  return [...frontierOf(list)][0];
}

function orderedIds(): string[] {
  return layoutGraph(tickets(), { nodeW: 1, nodeH: 1, rowGap: 1, colGap: 10 }).nodes.map((node) => node.id);
}

function move(delta: number) {
  const ids = orderedIds();
  if (!ids.length) return;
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

function selectedTicket(): Ticket | undefined {
  const id = selected() ?? currentId();
  return tickets().find((ticket) => ticket.id === id);
}

export async function refreshMap(cwd: string): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      appendLog(`refresh ${cwd}`);
      const { graph, gh } = await loadGithubMap(cwd);
      appendLog(`loaded ${graph.tickets.length} tickets via ${gh}`);
      setSnapshot({ graph, cwd });
    } catch (cause) {
      appendLog(`error ${message(cause)}`);
      setSnapshot((previous) => ({ ...previous, error: message(cause), cwd }));
    } finally {
      inflight = undefined;
      repaint?.();
    }
  })();
  return inflight;
}

function startTimer() {
  const timer = setInterval(() => {
    if (!panelShowing()) return;
    const cwd = snapshot().cwd ?? directory();
    void refreshMap(cwd);
  }, REFRESH_MS);
  (timer as { unref?: () => void }).unref?.();
}

function openInBrowser(ticket: Ticket) {
  if (!ticket.url) return;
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

function toggleView() {
  setView((mode) => (mode === "overview" ? "detail" : "overview"));
  panelInput?.toggleFullscreen();
  repaint?.();
}

function closePanel() {
  panelInput?.close();
  repaint?.();
}

function handleKey(event: KeyEvent) {
  if (event.eventType !== "press") return;
  if (!panelShowing()) return;

  const name = event.name;
  const plain = !event.ctrl && !event.meta && !event.shift && !event.super;
  let handled = true;

  switch (plain ? name : "") {
    case "up":
    case "left":
      move(-1);
      break;
    case "down":
    case "right":
      move(1);
      break;
    case "tab":
      nextFrontier();
      break;
    case "return":
    case "enter": {
      const ticket = selectedTicket();
      if (ticket) openInBrowser(ticket);
      break;
    }
    case "f":
      toggleView();
      break;
    case "r":
      void refreshMap(snapshot().cwd ?? directory());
      break;
    case "q":
    case "escape":
      closePanel();
      break;
    default:
      handled = false;
  }

  if (handled) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function Panel(props: { input: PanelInput; ctx: Plugin.Context }) {
  panelInput = props.input;

  if (!snapshot().graph && !inflight) void refreshMap(directory());
  if (!timerStarted) {
    timerStarted = true;
    startTimer();
  }
  // The panel owns the key layer, so it takes focus from the composer while open.
  if (!props.input.focused) queueMicrotask(() => props.input.focus());

  const buildFrame = (width: number, height: number): Cell[][] => {
    const graph = snapshot().graph;
    const back = props.ctx.theme.background.base;
    const text = props.ctx.theme.text.base;
    const muted = props.ctx.theme.text.muted;

    if (!graph) {
      const line = snapshot().error ? `map error: ${snapshot().error}` : "loading the map…";
      return Array.from({ length: height }, (_, row) =>
        Array.from({ length: width }, (_, column) => ({
          ch: row === 1 ? (line[column] ?? " ") : " ",
          fg: muted,
          bg: back,
        })),
      );
    }

    const options = { width, height, title: graph.title, selected: selected() ?? currentId() ?? "" };
    const rendered = view() === "detail" ? renderDetail(graph.tickets, options) : renderOverview(graph.tickets, options);
    const rows = rendered.split("\n");
    return Array.from({ length: height }, (_, row) =>
      Array.from({ length: width }, (_, column) => ({ ch: rows[row]?.[column] ?? " ", fg: text, bg: back })),
    );
  };

  return (
    <box
      width="100%"
      height="100%"
      focusable
      backgroundColor={props.ctx.theme.background.base}
      onMouseDown={() => props.input.focus()}
      renderAfter={function (this: Paintable, buffer: OptimizedBuffer) {
        panelInput = props.input;
        if (this.width <= 0 || this.height <= 0) return;
        const originX = Math.max(0, this.screenX);
        const originY = Math.max(0, this.screenY);
        const cells = buildFrame(this.width, this.height);
        for (let row = 0; row < cells.length; row++) {
          for (let column = 0; column < cells[row]!.length; column++) {
            const cell = cells[row]![column]!;
            buffer.setCell(originX + column, originY + row, cell.ch, cell.fg, cell.bg);
          }
        }
      }}
    />
  );
}

export default {
  id: ID,
  setup(ctx) {
    context = ctx;
    const renderer = ctx.renderer as unknown as {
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

    const panel = ctx.ui.slot({
      append: "session.panel",
      render: (input) => {
        appendLog(`slot render name=${input.name} width=${input.width} presentation=${input.presentation}`);
        return input.name === NAME ? <Panel input={input} ctx={ctx} /> : null;
      },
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
                const opened = ctx.ui.panel.open(NAME, { presentation: "panel" });
                appendLog(`open requested -> ${opened}`);
                if (!opened) {
                  ctx.ui.toast.show({ variant: "info", message: "Open a session first: /wayfinder works inside a session" });
                }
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
      ctx.ui.panel.close();
      context = undefined;
      panelInput = undefined;
    };
  },
} satisfies Plugin.Definition;
