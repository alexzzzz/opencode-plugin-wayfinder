/**
 * The plugin: one panel, one command, one key handler.
 *
 * Two host facts shape this file, both found by running it:
 * - the panel claim is sized by its content, so the box carries one spacer line
 *   per row and paints over them from `renderAfter`;
 * - slot claims do not pick up fine-grained signal updates, so the frame is built
 *   at paint time instead of being a reactive text tree.
 */

import { For, createRoot, createSignal, onCleanup, onMount } from "solid-js";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { KeyEvent, OptimizedBuffer, RGBA } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { REFRESH_MS } from "../gui/core/refresh.ts";
import {
  createPanelControllers,
  createPanelLifecycle,
  type MapKeyEvent,
  type PanelController,
  type PanelLifecycle,
} from "./controller.ts";
import { frontierOf } from "./layout.ts";
import { beginGrab, dragTo, type Grab } from "./pan.ts";
import { DRAG_CELLS, pressAt, resolveClick, type Click, type Press } from "./click.ts";
import { GESTURE_MS, readScroll, type ScrollDirection, type WheelState } from "./wheel.ts";
import { palette } from "./palette.ts";
import {
  inLegend,
  paintingFor as paintingFromCache,
  viewOptions,
  type Painting,
  type PaintingCache,
  type ResolvedView,
  type ViewOptions,
} from "./render.ts";
import type { Direction } from "./nav.ts";
import { paintCells } from "./paint.ts";
import { loadGithubMap } from "./source/github.ts";
import { stepZoom } from "./zoom.ts";
import { compensation, zoomAt } from "./view.ts";
import { Frame, type Role } from "./grid.ts";

const NAME = "wayfinder";
const ID = "wayfinder.tui";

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

/** Terminal rows, read once the renderer has measured itself and again on every resize. */
const [terminalHeight, setTerminalHeight] = createRoot(() => createSignal(0));

let context: Plugin.Context | undefined;
let panelInput: PanelInput | undefined;
let repaint: (() => void) | undefined;
/** Owns the live panel's key listener and refresh timer for this plugin generation. */
let lifecycle: PanelLifecycle | undefined;
let drag: Grab | undefined;
/** A press that may still turn into a click: where it started, what was under it, and whether it travelled. */
let press: Press | undefined;
/** The previous click, for the double-click that opens a ticket. */
let lastClick: Click | undefined;
/** The controller for the panel currently on screen. */
let active: PanelController | undefined;

const controllers = createPanelControllers({
  load: async (directory) => (await loadGithubMap(directory)).graph,
  onChange: () => repaint?.(),
});

/**
 * Painting caches kept per controller: the displayed frame and a prepared selection
 * target belong to that session's panel, so one session never reuses another's painting.
 */
const paintCaches = new WeakMap<PanelController, PaintingCache>();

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

/**
 * The view options for the cells on screen. The panel rectangle comes from the last paint
 * and the offsets from the controller, so a cell means the same thing after a pan or a
 * zoom, whether a click or an arrow key asks.
 */
function mapOptions(controller: PanelController): ResolvedView | undefined {
  const state = controller.snapshot();
  const graph = state.graph;
  const size = controller.painted()?.painting.options;
  if (!graph || !size) return undefined;
  // Nothing selected is an empty id: the map paints no frame in the accent and the view
  // reads it as "centre the map", which is exactly what the panel shows.
  return viewOptions({
    width: size.width,
    height: size.height,
    title: graph.title,
    selected: controller.selected() ?? "",
    panX: controller.pan().x,
    panY: controller.pan().y,
    zoom: controller.zoom(),
    error: state.error ?? "",
    warnings: graph.warnings,
  });
}

/**
 * The painting for a view: the panel's own last painting when it still answers for this
 * view, the target painting prepared by selection compensation when it matches, or a fresh
 * one otherwise. `canReuse` holds the whole test, including whether the tickets the
 * painting drew are the same list, so a refresh costs one layout pass instead of a picture
 * naming blocks that no longer exist.
 */
function paintingFor(controller: PanelController, options: ViewOptions): Painting {
  const list = controller.tickets();
  let cache = paintCaches.get(controller);
  if (!cache) {
    cache = {};
    paintCaches.set(controller, cache);
  }
  cache.displayed = controller.painted();
  return paintingFromCache(cache, list, options);
}

/** The painting a screen point lands on, and the point in that painting's own cells. */
function viewAt(
  controller: PanelController,
  point: { x: number; y: number },
): { painting: Painting; x: number; y: number } | undefined {
  const options = mapOptions(controller);
  const cached = controller.painted();
  if (!options || !cached) return undefined;
  return { painting: paintingFor(controller, options), x: point.x - cached.x, y: point.y - cached.y };
}

/** A press of an arrow key against the painting on screen. */
function stepKey(controller: PanelController, direction: Direction) {
  const options = mapOptions(controller);
  const from = controller.selected() ?? controller.currentId();
  if (!options || !from) return;
  controller.move(paintingFor(controller, options), from, direction);
}

function nextFrontier(controller: PanelController) {
  const ids = [...frontierOf(controller.tickets())];
  if (!ids.length) return;
  // With nothing selected the key starts the walk at the first ready ticket.
  const anchor = controller.selected();
  const index = anchor ? Math.max(-1, ids.indexOf(anchor)) : -1;
  applySelection(controller, ids[(index + 1) % ids.length]);
}

/** Open a ticket the way `Enter` does: the browser for GitHub, nothing yet for local. */
function openTicket(controller: PanelController, id: string | undefined) {
  const ticket = controller.tickets().find((entry) => entry.id === id);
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

function openSelected(controller: PanelController) {
  // Nothing selected means nothing to open: `Enter` acts on what the frame shows bright.
  openTicket(controller, controller.selected());
}

/**
 * Select a ticket, or none, without moving the map under the pointer. A map wider than the
 * panel is laid out centred on the selection, so a plain selection would scroll the
 * block the user just clicked away from the cursor, and the second click of a double click
 * would land on something else. Clearing does the same: the map stays where the eye left
 * it instead of jumping to a corner.
 */
function applySelection(controller: PanelController, id: string | undefined) {
  const options = mapOptions(controller);
  const before = controller.selected();
  const showing = options ? paintingFor(controller, options) : undefined;
  controller.select(id);
  if (showing) {
    // Any block tells how far the layout moved; the one that was selected is the one the
    // eye is on, so it is the one that has to stay put.
    const target = paintingFor(controller, viewOptions({ ...showing.options, selected: id ?? "" }));
    const next = compensation(showing, target, id ?? before);
    if (next) controller.setPan(next);
  }
  repaint?.();
}

/** Clears the live-panel globals and returns the controller they belonged to. */
function clearPanelState(): PanelController | undefined {
  panelInput = undefined;
  drag = undefined;
  press = undefined;
  lastClick = undefined;
  cancelWheel();
  wheelState = undefined;
  const controller = active;
  active = undefined;
  return controller;
}

/** Releases one controller's session state and its cached paintings. */
function closeController(controller: PanelController | undefined) {
  if (!controller) return;
  paintCaches.delete(controller);
  controllers.close(controller.panel);
}

function closePanel() {
  lifecycle?.release();
  closeController(clearPanelState());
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

function onWheel(
  controller: PanelController,
  event: {
    x: number;
    y: number;
    stopPropagation?: () => void;
    scroll?: { direction: ScrollDirection; delta: number };
  },
) {
  const direction = event.scroll?.direction as ScrollDirection | undefined;
  if (!direction) return;
  // The host reports every notch as delta 1; the wheel direction is the signal.
  event.stopPropagation?.();
  debug(`scroll ${direction} at ${event.x},${event.y}`);
  const here = viewAt(controller, { x: event.x, y: event.y });
  if (here && inLegend(here.painting, here.x, here.y)) return;
  const result = readScroll(wheelState, { x: event.x, y: event.y, direction }, Date.now());
  wheelState = result.state;
  cancelWheel();
  if (result.pan) {
    const pan = result.pan;
    const offset = controller.pan();
    controller.setPan({ x: offset.x + pan.x, y: offset.y + pan.y });
    repaint?.();
    return;
  }
  if (result.zoom !== undefined) {
    wheelAt(controller, { x: event.x, y: event.y }, result.zoom);
    return;
  }
  if (result.later !== undefined) {
    const at = { x: event.x, y: event.y };
    const notch = result.later;
    wheelTimer = setTimeout(() => {
      wheelTimer = undefined;
      wheelState = undefined;
      wheelAt(controller, at, notch);
    }, GESTURE_MS);
    (wheelTimer as { unref?: () => void }).unref?.();
  }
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
function wheelAt(controller: PanelController, point: { x: number; y: number }, steps: number) {
  const view = viewAt(controller, point);
  if (view && inLegend(view.painting, view.x, view.y)) return;
  if (!view) {
    // No picture yet: the zoom still moves, so the first frame opens at the new level.
    controller.setZoom(stepZoom(controller.zoom(), steps));
    repaint?.();
    return;
  }
  const target = zoomView(view.painting, steps);
  if (!target) return;
  const next = zoomAt(view.painting, paintingFor(controller, target), view);
  controller.setZoom(next.zoom);
  controller.setPan(next.pan);
  repaint?.();
}

/** Runs a map key already claimed by the lifecycle for the live focused panel. */
function runMapKey(name: string) {
  const controller = active;
  if (!controller) return;
  // Belt and braces: if the host handed focus to the composer for a moment, the next
  // plain key would land there, so the map takes focus back on every key it owns.
  panelInput?.focus();
  switch (name) {
    case "up":
    case "left":
    case "down":
    case "right":
      stepKey(controller, name);
      return;
    case "tab":
      nextFrontier(controller);
      return;
    case "return":
    case "enter":
      openSelected(controller);
      return;
    case "r":
      void controller.refresh();
      return;
    case "q":
    case "escape":
      closePanel();
      return;
    default:
      return;
  }
}

function buildFrame(
  width: number,
  height: number,
  controller: PanelController,
): { cells: Cell[][]; painting?: Painting } {
  const theme = context!.theme;
  const color = palette(theme);
  const toCells = (chars: readonly (readonly string[])[], roles: readonly (readonly Role[])[]): Cell[][] =>
    Array.from({ length: height }, (_, row) =>
      Array.from({ length: width }, (_, column) => ({
        ch: chars[row]?.[column] ?? " ",
        fg: color[roles[row]?.[column] ?? "chrome"],
        bg: theme.background.base,
      })),
    );

  const state = controller.snapshot();
  const graph = state.graph;
  if (!graph) {
    const frame = new Frame(width, height);
    const line = state.error ? `map error: ${state.error}` : "loading the map…";
    frame.text(0, 1, line, width, "chrome");
    return { cells: toCells(frame.cells, frame.roles) };
  }

  const options = viewOptions({
    width,
    height,
    title: graph.title,
    selected: controller.selected() ?? "",
    panX: controller.pan().x,
    panY: controller.pan().y,
    zoom: controller.zoom(),
    error: state.error ?? "",
    warnings: graph.warnings,
  });
  const painting = paintingFor(controller, options);
  return { cells: toCells(painting.cells, painting.roles), painting };
}

function Panel(props: { input: PanelInput; ctx: Plugin.Context; height: number; controller: PanelController }) {
  const controller = props.controller;
  let release: (() => boolean) | undefined;

  // The map takes the keyboard as it opens, not only when the mouse lands on it: a
  // panel that starts unfocused sends its first keystroke to the composer. The lifecycle
  // binds one key listener and one refresh timer to this mounted panel; closing the
  // panel through the host, another plugin, or a session switch runs this cleanup.
  onMount(() => {
    panelInput = props.input;
    active = controller;
    release = lifecycle?.show({
      name: props.input.name,
      sessionID: props.input.sessionID,
      // Read through the host's reactive slot input: a focused dialog blurs the panel
      // while leaving it mounted, and map keys belong to the dialog until focus returns.
      focused: () => props.input.focused,
    });
    props.input.focus();
    const state = controller.snapshot();
    if (!state.graph && state.error === undefined && !controller.inFlight()) void controller.refresh();
  });

  onCleanup(() => {
    const releaseCurrent = release;
    release = undefined;
    // A stale cleanup from a previous mount must not release the panel that replaced it.
    const released = releaseCurrent ? releaseCurrent() : true;
    if (released && active === controller) clearPanelState();
    const open = context?.ui.panel.current();
    const stillOpen = open?.name === NAME && open.sessionID === controller.panel;
    if (!(released && stillOpen)) {
      // Fullscreen toggles remount the slot, so let a replacement mount claim the
      // controller first; a host-side close or session switch leaves it unclaimed and
      // releases the old session's state without touching the new panel.
      queueMicrotask(() => {
        if (active === controller) return;
        closeController(controller);
      });
    }
    if (released) repaint?.();
  });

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
      props.input.focus();
      const left = event.button === undefined || event.button === 0;
      const view = viewAt(controller, event);
      // The legend card is chrome: a press on it starts no pan, selects nothing, opens
      // nothing and clears nothing.
      if (view && inLegend(view.painting, view.x, view.y)) {
        drag = undefined;
        press = left ? { ...pressAt(view.painting, view.x, view.y), x: event.x, y: event.y } : undefined;
        return;
      }
      drag = beginGrab(controller.pan(), event.x, event.y);
      press = left && view ? { ...pressAt(view.painting, view.x, view.y), x: event.x, y: event.y } : undefined;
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
      controller.setPan(dragTo(drag, event.x, event.y));
      repaint?.();
    },
    onMouseUp: () => {
      debug("up");
      drag = undefined;
      const click = press;
      press = undefined;
      const result = resolveClick(click, lastClick, Date.now());
      lastClick = result.last;
      if (result.clear) applySelection(controller, undefined);
      if (result.select) applySelection(controller, result.select);
      if (result.open) openTicket(controller, result.open);
    },
    onMouseScroll: (event: Parameters<typeof onWheel>[1]) => onWheel(controller, event),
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
        const { cells, painting } = buildFrame(this.width, this.height, controller);
        // The panel keeps the painting it just drew, with the cell it started at: every
        // later click, key and notch reads this one instead of laying the map out again.
        const list = controller.snapshot().graph?.tickets;
        if (painting && list) controller.setPainted({ painting, tickets: list, x: this.screenX, y: this.screenY });
        paintCells(
          cells,
          { drawText: (text, x, y, fg, bg) => buffer.drawText(text, x, y, fg, bg) },
          this.screenX,
          this.screenY,
        );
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

    // A fresh lifecycle object owns this plugin generation's keys and timer, so a hot
    // reload after disposal starts exactly one binding and one timer again.
    const instance = createPanelLifecycle({
      panelName: NAME,
      intervalMs: REFRESH_MS,
      attachKeys: (handler) => {
        const onKeypress = (event: KeyEvent) => handler(event as unknown as MapKeyEvent);
        renderer.keyInput?.on?.("keypress", onKeypress);
        return () => renderer.keyInput?.off?.("keypress", onKeypress);
      },
      schedule: (handler, ms) => {
        const timer = setInterval(handler, ms);
        (timer as { unref?: () => void }).unref?.();
        return () => clearInterval(timer);
      },
      onKey: (name) => runMapKey(name),
      onRefresh: () => {
        if (panelInput && active) void active.refresh();
      },
    });
    lifecycle = instance;

    const panel = ctx.ui.slot({
      append: "session.panel",
      render: (input) => {
        if (input.name !== NAME) {
          // The host slot now shows another panel: release Wayfinder's keys, timer and
          // session state before the old claim's cleanup runs.
          if (instance.slot(input.name)) {
            closeController(clearPanelState());
          }
          return null;
        }
        // Fullscreen gets the whole view; the two rows left alone are the host's own
        // chrome, which stays outside the panel whatever the presentation. A panel
        // keeps the height it has always had, because it shares the view with the chat.
        const rows = Math.max(12, (terminalHeight() || 32) - 2);
        const height = input.presentation === "fullscreen" ? rows : Math.min(30, rows);
        // Each session's panel keeps its own map and selection; a directory change on the
        // same session resets that controller and discards any load still in flight.
        const controller = controllers.get(cwd(), input.sessionID);
        return <Panel input={input} ctx={ctx} height={height} controller={controller} />;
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
                cancelWheel();
                wheelState = undefined;
                const opened = ctx.ui.panel.open(NAME, { presentation: "fullscreen" });
                if (!opened) {
                  ctx.ui.toast.show({ variant: "info", message: "Open a session first: the map lives in a session panel" });
                  return;
                }
                const sessionID = ctx.ui.panel.current()?.sessionID ?? "";
                const controller = controllers.get(cwd(), sessionID);
                active = controller;
                // A map that opens starts on the frontier: the selection a previous visit
                // left, or cleared, is not a decision about this one, so the controller is
                // cleared before the refresh seeds the new frontier.
                controller.open();
                paintCaches.delete(controller);
                void controller.refresh();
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
      instance.dispose();
      if (lifecycle === instance) lifecycle = undefined;
      closeController(clearPanelState());
      repaint = undefined;
      context = undefined;
    };
  },
} satisfies Plugin.Definition;
