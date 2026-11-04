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
import {
  canReuse,
  paintMap,
  ticketAt,
  viewOptions,
  type CachedPainting,
  type Painting,
  type ResolvedView,
  type ViewOptions,
} from "./render.ts";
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
/**
 * The panel rectangle from the last paint, with the painting it painted and the tickets it
 * drew: the wheel needs it to find the pointer's cell, and every read of the map's geometry
 * comes from the same painting the eye saw.
 */
let painted: (CachedPainting & { x: number; y: number }) | undefined;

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
function mapOptions(): ResolvedView | undefined {
  const graph = snapshot().graph;
  const size = painted?.painting.options;
  if (!graph || !size) return undefined;
  // Nothing selected is an empty id: the map paints no frame in the accent and the view
  // reads it as "centre the map", which is exactly what the panel shows.
  return viewOptions({
    width: size.width,
    height: size.height,
    title: graph.title,
    selected: selected() ?? "",
    panX: pan().x,
    panY: pan().y,
    zoom: zoom(),
  });
}

/**
 * The painting for a view: the panel's own last painting when it still answers for this
 * view, a fresh one otherwise. `canReuse` holds the whole test, including whether the
 * tickets are the ones the painting drew, so a refresh costs one layout pass instead of a
 * picture naming blocks that no longer exist.
 */
function paintingFor(options: ViewOptions): Painting {
  const list = tickets();
  if (painted && canReuse(painted, list, options)) return painted.painting;
  return paintMap(list, options);
}

/** The painting a screen point lands on, and the point in that painting's own cells. */
function viewAt(point: { x: number; y: number }): { painting: Painting; x: number; y: number } | undefined {
  const options = mapOptions();
  if (!options || !painted) return undefined;
  return { painting: paintingFor(options), x: point.x - painted.x, y: point.y - painted.y };
}

/** Arrow keys walk the map as it is drawn: the block that way, not the next id. */
function move(painting: Painting, from: string | undefined, direction: Direction) {
  const next = from ? step(painting.hits, from, direction) : undefined;
  if (!next) return;
  setSelected(next);
  repaint?.();
}

/** A press of an arrow key against the painting on screen. */
function stepKey(direction: Direction) {
  const options = mapOptions();
  const from = selected() ?? currentId();
  if (!options || !from) return;
  move(paintingFor(options), from, direction);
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
 * The pan that keeps a block under the pointer when the selection changes: `painting` is
 * the frame on screen, `target` the painting of the view being selected, and the pan is the
 * one that frame was painted with. Each side is one painting, so the distance is read from
 * one layout pass per view.
 */
export function compensation(painting: Painting, target: Painting, anchor: string | undefined): Pan | undefined {
  const was = anchor ? painting.hits.find((hit) => hit.id === anchor) : undefined;
  const now = anchor ? target.hits.find((hit) => hit.id === anchor) : undefined;
  if (!was || !now || (was.x === now.x && was.y === now.y)) return undefined;
  return {
    x: painting.options.panX + (was.x - now.x),
    y: painting.options.panY + (was.y - now.y),
  };
}

/**
 * Select a ticket, or none, without moving the map under the pointer. A map wider than the
 * panel is laid out centred on the selection, so a plain `setSelected` would scroll the
 * block the user just clicked away from the cursor, and the second click of a double click
 * would land on something else. Clearing does the same: the map stays where the eye left
 * it instead of jumping to a corner.
 */
function applySelection(id: string | undefined) {
  const options = mapOptions();
  const before = selected();
  const showing = options ? paintingFor(options) : undefined;
  picked = true;
  setSelected(id);
  if (showing) {
    // Any block tells how far the layout moved; the one that was selected is the one the
    // eye is on, so it is the one that has to stay put.
    const target = paintingFor(viewOptions({ ...showing.options, selected: id ?? "" }));
    const next = compensation(showing, target, id ?? before);
    if (next) setPan(next);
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
    wheelAt({ x: event.x, y: event.y }, result.zoom);
    return;
  }
  if (result.later !== undefined) {
    const at = { x: event.x, y: event.y };
    const notch = result.later;
    wheelTimer = setTimeout(() => {
      wheelTimer = undefined;
      wheelState = undefined;
      wheelAt(at, notch);
    }, GESTURE_MS);
    (wheelTimer as { unref?: () => void }).unref?.();
  }
}

/**
 * One zoom step at a pointer inside a painting. The ticket under the pointer stays under
 * it: the pin is a fraction of the ticket's box, so it scales with the box, and a pointer
 * that is near no ticket falls back to keeping the pan relative to the spacing.
 *
 * `unpanned` is the same map at the new zoom with no pan of its own, which is the frame the
 * landing point is measured against. Both paintings arrive as values, so a check can make
 * this call with its own pair instead of reading the panel's state.
 */
export function zoomAt(
  painting: Painting,
  unpanned: Painting,
  pointer: { x: number; y: number },
): { zoom: number; pan: Pan } {
  const from = painting.options.zoom;
  const to = unpanned.options.zoom;
  const pin = pinAt(painting.hits, pointer.x, pointer.y);
  const target = pin ? unpanned.hits.find((hit) => hit.id === pin.id) : undefined;
  const offset = { x: painting.options.panX, y: painting.options.panY };
  if (!pin || !target) return { zoom: to, pan: scalePan(offset, to / from) };
  return { zoom: to, pan: panToPin(pin, target, pointer) };
}

/**
 * The view one wheel notch lands on: the next zoom step with no pan of its own, because the
 * pan that lands the pin is measured from the unpanned layout.
 */
function zoomView(painting: Painting, steps: number): ViewOptions | undefined {
  const from = painting.options.zoom;
  const to = stepZoom(from, steps);
  if (to === from) return undefined;
  return viewOptions({ ...painting.options, zoom: to, panX: 0, panY: 0 });
}

/** A wheel notch or a finger's pan at a screen point: the painting decides, the panel stores. */
function wheelAt(point: { x: number; y: number }, steps: number) {
  const view = viewAt(point);
  if (!view) {
    // No picture yet: the zoom still moves, so the first frame opens at the new level.
    setZoom(stepZoom(zoom(), steps));
    repaint?.();
    return;
  }
  const target = zoomView(view.painting, steps);
  if (!target) return;
  const next = zoomAt(view.painting, paintingFor(target), view);
  setZoom(next.zoom);
  setPan(next.pan);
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
      stepKey(name);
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

function buildFrame(width: number, height: number): { cells: Cell[][]; painting?: Painting } {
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
    return { cells };
  }

  const options = viewOptions({
    width,
    height,
    title: graph.title,
    selected: selected() ?? "",
    panX: pan().x,
    panY: pan().y,
    zoom: zoom(),
  });
  const painting = paintingFor(options);
  const color = palette(theme);
  const cells = Array.from({ length: height }, (_, row) =>
    Array.from({ length: width }, (_, column) => ({
      ch: painting.rows[row]?.[column] ?? " ",
      fg: color[painting.roles[row]?.[column] ?? "chrome"],
      bg: theme.background.base,
    })),
  );
  return { cells, painting };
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
      const view = viewAt(event);
      press = left
        ? { x: event.x, y: event.y, id: view ? ticketAt(view.painting, view.x, view.y) : undefined, moved: false }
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
        const { cells, painting } = buildFrame(this.width, this.height);
        // The panel keeps the painting it just drew, with the cell it started at: every
        // later click, key and notch reads this one instead of laying the map out again.
        const list = snapshot().graph?.tickets;
        if (painting && list) painted = { painting, tickets: list, x: this.screenX, y: this.screenY };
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
