/**
 * The plugin: one panel, one command, one keymap layer.
 *
 * Decisions: entry point and keys (#7), node contents (#6), transport (#5),
 * model (#4), layout and views (#3).
 */

import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { Plugin } from "@opencode/plugin/tui";
import { frontierOf, layoutGraph, type Ticket } from "./layout.ts";
import type { MapGraph } from "./map.ts";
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

function openInBrowser(ticket: Ticket) {
  const url = (ticket as Ticket & { url?: string }).url;
  if (!url) return;
  const command =
    process.platform === "win32"
      ? ["cmd", "/c", "start", "", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
  } catch {
    // a browser that refuses to start is not worth a crash
  }
}

function Panel(props: { input: PanelInput; ctx: Plugin.Context }) {
  const [graph, setGraph] = createSignal<MapGraph>();
  const [error, setError] = createSignal<string>();
  const [selected, setSelected] = createSignal<string>();
  const [view, setView] = createSignal<"overview" | "detail">("overview");
  const [size, setSize] = createSignal({ width: 80, height: 24 });
  let box: { width: number; height: number } | undefined;

  const cwd = () => (props.ctx.location as { directory?: string } | undefined)?.directory ?? process.cwd();

  const refresh = async () => {
    try {
      const { graph: loaded } = await loadGithubMap(cwd());
      setGraph(loaded);
      setError(undefined);
      const current = selected();
      if (!current || !loaded.tickets.some((ticket) => ticket.id === current)) {
        setSelected([...frontierOf(loaded.tickets)][0] ?? loaded.tickets[0]?.id);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  onMount(refresh);
  onCleanup(() => undefined);

  const order = createMemo(() => {
    const current = graph();
    if (!current) return [] as string[];
    return layoutGraph(current.tickets, { nodeW: 1, nodeH: 1, rowGap: 1, colGap: 10 }).nodes.map((node) => node.id);
  });

  const move = (delta: number) => {
    const ids = order();
    if (!ids.length) return;
    const index = Math.max(0, ids.indexOf(selected() ?? ids[0]!));
    setSelected(ids[(index + delta + ids.length) % ids.length]);
  };

  const nextFrontier = () => {
    const current = graph();
    if (!current) return;
    const ids = [...frontierOf(current.tickets)];
    if (!ids.length) return;
    const index = Math.max(0, ids.indexOf(selected() ?? ids[0]!));
    setSelected(ids[(index + 1) % ids.length]);
  };

  const openSelected = () => {
    const current = graph();
    const ticket = current?.tickets.find((entry) => entry.id === selected());
    if (ticket) openInBrowser(ticket);
  };

  props.ctx.keymap.layer(() => ({
    target: () => box as never,
    commands: [
      { id: "wayfinder.up", title: "Previous ticket", bind: "up", run: () => move(-1) },
      { id: "wayfinder.down", title: "Next ticket", bind: "down", run: () => move(1) },
      { id: "wayfinder.left", title: "Previous ticket", bind: "left", run: () => move(-1) },
      { id: "wayfinder.right", title: "Next ticket", bind: "right", run: () => move(1) },
      { id: "wayfinder.frontier", title: "Next ready ticket", bind: "tab", run: nextFrontier },
      { id: "wayfinder.open", title: "Open ticket", bind: "enter", run: openSelected },
      {
        id: "wayfinder.view",
        title: "Toggle detail",
        bind: "f",
        run: () => {
          setView((current) => (current === "overview" ? "detail" : "overview"));
          props.input.toggleFullscreen();
        },
      },
      { id: "wayfinder.refresh", title: "Refresh map", bind: "r", run: () => void refresh() },
      { id: "wayfinder.close", title: "Close map", bind: "q", run: () => props.input.close() },
    ],
  }));

  const frame = createMemo(() => {
    const current = graph();
    if (!current) return undefined;
    const options = { width: size().width, height: size().height, title: current.title, selected: selected() ?? "" };
    return view() === "detail" ? renderDetail(current.tickets, options) : renderOverview(current.tickets, options);
  });

  const tint = () => props.ctx.theme.text.base;

  return (
    <box
      ref={(element) => (box = element as unknown as { width: number; height: number })}
      width="100%"
      height="100%"
      flexDirection="column"
      overflow="hidden"
      focusable
      backgroundColor={props.ctx.theme.background.base}
      onMouseDown={() => props.input.focus()}
      onSizeChange={function (this: { width: number; height: number }) {
        if (this.width > 0 && this.height > 0) setSize({ width: this.width, height: this.height });
      }}
    >
      <Show
        when={frame()}
        fallback={
          <text fg={props.ctx.theme.text.muted} bg={props.ctx.theme.background.base}>
            {error() ?? "loading the map…"}
          </text>
        }
      >
        <For each={(frame() ?? "").split("\n")}>
          {(line) => (
            <text fg={tint()} bg={props.ctx.theme.background.base}>
              {line}
            </text>
          )}
        </For>
      </Show>
      <Show when={error() && frame()}>
        <text fg={props.ctx.theme.text.muted} bg={props.ctx.theme.background.base}>
          {`! ${error()}`}
        </text>
      </Show>
    </box>
  );
}

export default {
  id: ID,
  setup(ctx) {
    const panel = ctx.ui.slot({
      append: "session.panel",
      render: (input) => (input.name === NAME ? <Panel input={input} ctx={ctx} /> : null),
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
                ctx.ui.panel.open(NAME, { presentation: "panel" });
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
    };
  },
} satisfies Plugin.Definition;
