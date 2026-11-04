/**
 * The plugin: one panel, one command, one key handler.
 *
 * Two host facts shape this file, both found by running it:
 * - the panel claim is sized by its content, so the box carries one spacer line
 *   per row and paints over them from `renderAfter`;
 * - slot claims do not pick up fine-grained signal updates, so the frame is built
 *   at paint time instead of being a reactive text tree.
 */

import { For, createRoot, createSignal, onMount } from "solid-js";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { KeyEvent, OptimizedBuffer, RGBA } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { frontierOf, type Ticket } from "./layout.ts";
import type { MapGraph } from "./map.ts";
import { NO_PAN, beginGrab, dragTo, scalePan, type Grab, type Pan } from "./pan.ts";
import { panToPin, pinAt } from "./cursor.ts";
import { DOUBLE_CLICK_MS, DRAG_CELLS, resolveClick, type Click, type Press } from "./click.ts";
import { GESTURE_MS, readScroll, type ScrollDirection, type WheelState } from "./wheel.ts";
import { palette } from "./palette.ts";
import { paintMap, mapHits } from "./render.ts";
import { step, type Direction } from "./nav.ts";
import { loadGithubMap } from "./source/github.ts";
import { DEFAULT_ZOOM, stepZoom } from "./zoom.ts";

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
const [pan, setPan] = createRoot(() => createSignal<Pan>(NO_PAN));
const [zoom, setZoom] = createRoot(() => createSignal<number>(DEFAULT_ZOOM));
/** Terminal rows, read once the renderer has measured itself and again on every resize. */
const [terminalHeight, setTerminalHeight] = createRoot(() => createSignal(0));

let context: Plugin.Context | undefined;
let panelInput: PanelInput | undefined;
let inflight: Promise<void> | undefined;
let repaint: (() => void) | undefined;
let detachKeys: (() => void) | undefined;
let timerStarted = false;
let drag: Grab | undefined;
/** A press that may still turn into a click: where it started, what was under it, and whether it travelled. */
let press: Press | undefined;
/** The previous click, for the double-click that opens a ticket. */
let lastClick: Click | undefined;
/**
 * True once the human picked a block or cleared the map. A refresh seeds the frontier only
 * while nobody has decided: otherwise the next refresh would undo a click that stepped off
 * the map, and the block would light up again half a minute later.
 */
let picked = false;
/** The panel rectangle from the last paint: the wheel needs it to find the pointer's cell. */
let painted: { width: number; height: number; x: number; y: number } | undefined;

function cwd(): string {
  return (context?.location as { directory?: string } | undefined)?.directory ?? process.cwd();
}

/**
 * Panel events, appended to `temp/wayfinder.log` when `WAYFINDER_DEBUG=1`. A terminal
 * reports a finger and a wheel the same way, so the only way to tell what a device really
 * sends is to write the events down and read them.
 */
const DEBUG = process.env.WAYFINDER_DEBUG === "1";

function debug(line: string) {
  if (!DEBUG) return;
  try {
    const dir = join(cwd(), "temp");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "wayfinder.log"), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // a log that cannot be written is not worth a crash
  }
}

async function refresh(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const { graph } = await loadGithubMap(cwd());
      setSnapshot({ graph });
      // The map opens on the frontier, and a refresh keeps a choice the human made. A map
      // the human cleared stays clear, and a choice whose ticket is gone is no choice.
      const chosen = selected();
      if (chosen !== undefined && !graph.tickets.some((ticket) => ticket.id === chosen)) {
        picked = false;
        setSelected(undefined);
      }
      if (!picked && selected() === undefined) setSelected([...frontierOf(graph.tickets)][0] ?? graph.tickets[0]?.id);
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

/**
 * The view options for the cells on screen. The panel rectangle comes from the last paint
 * and the offsets from the live signals, so a cell means the same thing after a pan or a
 * zoom, whether a click or an arrow key asks.
 */
function mapOptions() {
  const graph = snapshot().graph;
  const size = painted;
  if (!graph || !size) return undefined;
  return {
    width: size.width,
    height: size.height,
    title: graph.title,
    // Nothing selected is an empty id: the map paints no frame in the accent and the view
    // reads it as "centre the map", which is exactly what the panel shows.
    selected: selected() ?? "",
    panX: pan().x,
    panY: pan().y,
    zoom: zoom(),
  };
}

/** Arrow keys walk the map as it is drawn: the block that way, not the next id. */
function move(direction: Direction) {
  const list = tickets();
  const options = mapOptions();
  const anchor = selected() ?? currentId();
  if (!list.length || !options || !anchor) return;
  const next = step(mapHits(list, options), anchor, direction);
  if (!next) return;
  setSelected(next);
  repaint?.();
}

function nextFrontier() {
  const ids = [...frontierOf(tickets())];
  if (!ids.length) return;
  // With nothing selected the key starts the walk at the first ready ticket.
  const anchor = selected();
  const index = anchor ? Math.max(-1, ids.indexOf(anchor)) : -1;
  applySelection(ids[(index + 1) % ids.length]);
}

/** Open a ticket the way `Enter` does: the browser for GitHub, nothing yet for local. */
function openTicket(id: string | undefined) {
  const ticket = tickets().find((entry) => entry.id === id);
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

function openSelected() {
  // Nothing selected means nothing to open: `Enter` acts on what the frame shows bright.
  openTicket(selected());
}

/**
 * The ticket under a screen cell. The panel rectangle comes from the last paint and the
 * offsets from the live signals, so a cell means the same thing after a pan or a zoom.
 * Only a cell inside a ticket counts: a click next to a box finds no ticket, and the
 * release clears the selection instead (see `resolveClick`).
 */
function ticketAt(x: number, y: number): string | undefined {
  const graph = snapshot().graph;
  const size = painted;
  const options = mapOptions();
  if (!graph || !size || !options) return undefined;
  const pin = pinAt(mapHits(graph.tickets, options), x - size.x, y - size.y);
  return pin?.fx === undefined ? undefined : pin.id;
}

/**
 * Select a ticket, or none, without moving the map under the pointer. A map wider than the
 * panel is laid out centred on the selection, so a plain `setSelected` would scroll the
 * block the user just clicked away from the cursor, and the second click of a double click
 * would land on something else. Clearing does the same: the map stays where the eye left
 * it instead of jumping to a corner. The compensating pan is the distance a block moved.
 */
function applySelection(id: string | undefined) {
  const graph = snapshot().graph;
  const size = painted;
  const before = selected();
  const offset = pan();
  picked = true;
  setSelected(id);
  if (graph && size && before !== id) {
    const base = { width: size.width, height: size.height, title: graph.title, panX: offset.x, panY: offset.y, zoom: zoom() };
    // Any block tells how far the layout moved; the one that was selected is the one the
    // eye is on, so it is the one that has to stay put.
    const anchor = id ?? before;
    const was = anchor ? mapHits(graph.tickets, { ...base, selected: before ?? "" }).find((hit) => hit.id === anchor) : undefined;
    const now = anchor ? mapHits(graph.tickets, { ...base, selected: id ?? "" }).find((hit) => hit.id === anchor) : undefined;
    if (was && now && (was.x !== now.x || was.y !== now.y)) {
      setPan({ x: offset.x + (was.x - now.x), y: offset.y + (was.y - now.y) });
    }
  }
  repaint?.();
}

function closePanel() {
  panelInput = undefined;
  painted = undefined;
  cancelWheel();
  wheelState = undefined;
  context?.ui.panel.close();
  repaint?.();
}

/**
 * Wheel zoom, and the finger that a touchscreen sends in its place.
 *
 * A wheel is notches: the pointer holds still and one event is one step. A touchscreen
 * turns a finger drag into a stream of scroll events, and the host reports them exactly as
 * it reports a wheel, so `readScroll` weighs the clock and the pointer: a stream that moves
 * the pointer pans the map, a stream too fast for a thumb zooms, and a lone notch zooms
 * once nothing follows it. The zoom of the first notch waits for that verdict, because a
 * finger that starts moving should not have zoomed the map first.
 */
let wheelState: WheelState | undefined;
let wheelTimer: ReturnType<typeof setTimeout> | undefined;

function cancelWheel() {
  if (wheelTimer) clearTimeout(wheelTimer);
  wheelTimer = undefined;
}

function onWheel(event: {
  x: number;
  y: number;
  stopPropagation?: () => void;
  scroll?: { direction: ScrollDirection; delta: number };
}) {
  const direction = event.scroll?.direction as ScrollDirection | undefined;
  if (!direction) return;
  // The host reports every notch as delta 1; the wheel direction is the signal.
  event.stopPropagation?.();
  debug(`scroll ${direction} at ${event.x},${event.y}`);
  const result = readScroll(wheelState, { x: event.x, y: event.y, direction }, Date.now());
  wheelState = result.state;
  cancelWheel();
  if (result.pan) {
    const pan = result.pan;
    setPan((offset) => ({ x: offset.x + pan.x, y: offset.y + pan.y }));
    repaint?.();
    return;
  }
  if (result.zoom !== undefined) {
    zoomBy(result.zoom, event);
    return;
  }
  if (result.later !== undefined) {
    const at = { x: event.x, y: event.y };
    const notch = result.later;
    wheelTimer = setTimeout(() => {
      wheelTimer = undefined;
      wheelState = undefined;
      zoomBy(notch, at);
    }, GESTURE_MS);
    (wheelTimer as { unref?: () => void }).unref?.();
  }
}

/**
 * One zoom step at the pointer. The ticket under the pointer stays under it: the pin is a
 * fraction of the ticket's box, so it scales with the box, and a pointer that is near no
 * ticket falls back to keeping the pan relative to the spacing.
 */
function zoomBy(steps: number, at: { x: number; y: number }) {
  const before = zoom();
  const next = stepZoom(before, steps);
  if (next === before) return;

  const graph = snapshot().graph;
  const size = painted;
  if (!graph || !size) {
    setZoom(next);
    repaint?.();
    return;
  }

  const base = { width: size.width, height: size.height, title: graph.title, selected: selected() ?? "" };
  const pointer = { x: at.x - size.x, y: at.y - size.y };
  const current = mapHits(graph.tickets, { ...base, zoom: before, panX: pan().x, panY: pan().y });
  const pin = pinAt(current, pointer.x, pointer.y);
  const target = pin && mapHits(graph.tickets, { ...base, zoom: next }).find((hit) => hit.id === pin.id);

  setZoom(next);
  if (!pin || !target) {
    setPan((offset) => scalePan(offset, next / before));
  } else {
    setPan(panToPin(pin, target, pointer));
  }
  repaint?.();
}

/** The keys the map uses while it is open; every other key belongs to the host. */
const MAP_KEYS = new Set(["up", "left", "down", "right", "tab", "return", "enter", "r", "q", "escape"]);

function handleKey(event: KeyEvent) {
  if (!panelInput) return;
  const name = String((event as { name?: string }).name ?? "");
  if (!MAP_KEYS.has(name)) return;
  // The map owns the keys it uses while it is open. Without this the host also reads an
  // arrow key as focus navigation, moves the caret to the composer, and the next `q`
  // types into the prompt instead of closing the map: the renderer runs global keypress
  // handlers first and honours `preventDefault`, so claiming the key here is enough.
  event.preventDefault();
  event.stopPropagation();
  // Belt and braces: if the host read the same key first and handed focus to the composer,
  // the next plain key would land there, so the map takes focus back on every key it uses.
  panelInput.focus();
  switch (name) {
    case "up":
    case "left":
    case "down":
    case "right":
      move(name);
      return;
    case "tab":
      nextFrontier();
      return;
    case "return":
    case "enter":
      openSelected();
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

  const options = { width, height, title: graph.title, selected: selected() ?? "", panX: pan().x, panY: pan().y, zoom: zoom() };
  const painted = paintMap(graph.tickets, options);
  const color = palette(theme);
  return Array.from({ length: height }, (_, row) =>
    Array.from({ length: width }, (_, column) => ({
      ch: painted.rows[row]?.[column] ?? " ",
      fg: color[painted.roles[row]?.[column] ?? "chrome"],
      bg: theme.background.base,
    })),
  );
}

function Panel(props: { input: PanelInput; ctx: Plugin.Context; height: number }) {
  panelInput = props.input;
  // The map takes the keyboard as it opens, not only when the mouse lands on it: a
  // panel that starts unfocused sends its first keystroke to the composer.
  onMount(() => props.input.focus());

  // Panning is a grab: the drag start stores the offset, and every move adds the
  // distance travelled. The handlers sit on the spacer lines too, because a hit
  // test hits the topmost renderable, and those lines cover the panel.
  //
  // A press that never travels is a click: it selects the block under the pointer on
  // release, and a second click on the same block within the double-click window opens
  // it, which is what `Enter` does. A press that travels is a pan and selects nothing.
  const mouse = {
    onMouseDown: (event: { x: number; y: number; button?: number }) => {
      // Any button grabs and pans: a map has no context menu, so a right drag that does
      // nothing reads as broken. Only the left button can start a click, though, so a
      // right press never selects and never opens.
      debug(`down ${event.x},${event.y} button=${event.button ?? "none"}`);
      drag = beginGrab(pan(), event.x, event.y);
      props.input.focus();
      const left = event.button === undefined || event.button === 0;
      press = left
        ? { x: event.x, y: event.y, id: ticketAt(event.x, event.y), moved: false }
        : undefined;
    },
    onMouseDrag: (event: { x: number; y: number }) => {
      debug(`drag ${event.x},${event.y}`);
      if (!drag) return;
      if (press && (Math.abs(event.x - press.x) > DRAG_CELLS || Math.abs(event.y - press.y) > DRAG_CELLS)) {
        press.moved = true;
      }
      // A drag of any button breaks a pending double click: the pointer left the block,
      // and the next press is a fresh start rather than a second click.
      if (Math.abs(event.x - drag.x) > DRAG_CELLS || Math.abs(event.y - drag.y) > DRAG_CELLS) {
        lastClick = undefined;
      }
      setPan(dragTo(drag, event.x, event.y));
      repaint?.();
    },
    onMouseUp: () => {
      debug("up");
      drag = undefined;
      const click = press;
      press = undefined;
      const result = resolveClick(click, lastClick, Date.now());
      lastClick = result.last;
      if (result.clear) applySelection(undefined);
      if (result.select) applySelection(result.select);
      if (result.open) openTicket(result.open);
    },
    onMouseScroll: onWheel,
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
        painted = { width: this.width, height: this.height, x: this.screenX, y: this.screenY };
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
      on?: (event: string, handler: () => void) => void;
      off?: (event: string, handler: () => void) => void;
      keyInput?: { on?: (event: string, handler: (event: KeyEvent) => void) => void; off?: (event: string, handler: (event: KeyEvent) => void) => void };
    };

    // Setup runs before the renderer has measured the terminal, so the row count is
    // read again on every resize and on every repaint instead of being frozen here.
    const syncHeight = () => {
      const rows = renderer.height;
      if (typeof rows === "number" && rows > 0) setTerminalHeight(rows);
    };
    syncHeight();
    renderer.on?.("resize", syncHeight);

    repaint = () => {
      syncHeight();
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

    const panel = ctx.ui.slot({
      append: "session.panel",
      render: (input) => {
        // Fullscreen gets the whole view; the two rows left alone are the host's own
        // chrome, which stays outside the panel whatever the presentation. A panel
        // keeps the height it has always had, because it shares the view with the chat.
        const rows = Math.max(12, (terminalHeight() || 32) - 2);
        const height = input.presentation === "fullscreen" ? rows : Math.min(30, rows);
        return input.name === NAME ? <Panel input={input} ctx={ctx} height={height} /> : null;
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
                setPan(NO_PAN);
                setZoom(DEFAULT_ZOOM);
                // A map that opens starts on the frontier: the selection a previous visit
                // left, or cleared, is not a decision about this one.
                picked = false;
                cancelWheel();
                wheelState = undefined;
                const opened = ctx.ui.panel.open(NAME, { presentation: "fullscreen" });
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
      renderer.off?.("resize", syncHeight);
      detachKeys?.();
      detachKeys = undefined;
      context = undefined;
      panelInput = undefined;
    };
  },
} satisfies Plugin.Definition;
