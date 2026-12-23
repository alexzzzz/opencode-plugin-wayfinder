/**
 * Per-session state and host resources for the terminal map panel.
 *
 * The terminal host renders one panel at a time, but a map belongs to the session and
 * repository that opened it. Each panel identity owns its own snapshot, in-flight load,
 * selection, picked state, pan, zoom and last painting, so switching sessions never
 * paints another repository's map or joins another directory's load. Changing the
 * directory resets the state and makes any result still in flight stale; a result whose
 * directory or generation no longer matches is discarded instead of installed.
 *
 * The panel lifecycle owns the other half of the panel: one key listener and one refresh
 * timer while a Wayfinder panel is live and focused. Closing the panel, rendering another
 * panel name, or disposing the plugin releases both; a focused dialog keeps its keys.
 *
 * Host-free on purpose: the TUI entry point passes a loader and repaint callback, and the
 * lifecycle takes the key subscription and timer scheduler as arguments, so checks drive
 * the same controllers without a terminal or Solid.
 */

import { frontierOf, type Ticket } from "./layout.ts";
import type { MapGraph } from "./map.ts";
import { step, type Direction } from "./nav.ts";
import { NO_PAN, type Pan } from "./pan.ts";
import { nextSnapshot, openPanelSelection, type Snapshot } from "./panel.ts";
import { paintingFor as paintFor, type CachedPainting, type Painting, type PaintingCache, type ViewOptions } from "./render.ts";
import { DEFAULT_ZOOM } from "./zoom.ts";

/** The panel rectangle from the last paint, with the painting it painted and its tickets. */
export interface PaintedPanel extends CachedPainting {
  readonly x: number;
  readonly y: number;
}

export interface PanelControllerOptions {
  /** Session/panel identity the controller's state belongs to. */
  readonly panel: string;
  /** The active repository directory the panel is showing now. */
  readonly directory: string;
  /** Loads one repository's map from its directory. */
  readonly load: (directory: string) => Promise<MapGraph>;
  /**
   * Called when state or selection changed and the host should repaint. The view-only
   * mutators `setPan`, `setZoom` and `setPainted` do not notify; their caller repaints.
   */
  readonly onChange?: () => void;
}

export interface PanelController {
  readonly panel: string;
  /** The current repository directory this controller represents. */
  directory(): string;
  snapshot(): Snapshot;
  tickets(): Ticket[];
  selected(): string | undefined;
  picked(): boolean;
  pan(): Pan;
  zoom(): number;
  painted(): PaintedPanel | undefined;
  inFlight(): boolean;

  /**
   * Points the controller at the panel's current directory. A changed directory clears
   * all state and abandons a load still in flight for the previous one.
   */
  setDirectory(directory: string): boolean;
  /** Starts a fresh visit: clears the human's selection, pan and zoom choices. */
  open(): void;
  /** Releases the controller's state; a load that settles later is discarded. */
  reset(): void;
  /** Loads or joins the in-flight refresh for the current directory. */
  refresh(): Promise<void>;
  /** A human pick: selects a ticket, or clears the selection with `undefined`. */
  select(id: string | undefined): void;
  /** Arrow-key movement: selects the block that way and marks the selection picked. */
  move(painting: Painting, from: string | undefined, direction: Direction): string | undefined;
  /** The selection refresh falls back to when nobody picked, or the picked one if still present. */
  currentId(): string | undefined;
  /** The painting for a view, reusing this controller's displayed or prepared one. */
  painting(view: ViewOptions): Painting;
  /** Updates the view offset without notifying; the caller repaints. */
  setPan(pan: Pan): void;
  /** Updates the zoom without notifying; the caller repaints. */
  setZoom(zoom: number): void;
  /** Records the panel rectangle and painting the host just drew, without notifying. */
  setPainted(painted: PaintedPanel | undefined): void;
}

export function createPanelController(options: PanelControllerOptions): PanelController {
  let directory = options.directory;
  let generation = 0;
  let snapshot: Snapshot = {};
  let picked = false;
  let choice: string | undefined;
  let offset: Pan = NO_PAN;
  let zoomLevel = DEFAULT_ZOOM;
  let frame: PaintedPanel | undefined;
  let paintingCache: PaintingCache = {};
  let inflight: Promise<void> | undefined;

  const notify = () => options.onChange?.();

  const resetVisit = () => {
    picked = false;
    choice = undefined;
    offset = NO_PAN;
    zoomLevel = DEFAULT_ZOOM;
    frame = undefined;
    paintingCache = {};
  };

  const clear = () => {
    generation++;
    snapshot = {};
    resetVisit();
    // The old promise compares by identity, so it can no longer clear or notify anything.
    inflight = undefined;
  };

  const tickets = (): Ticket[] => snapshot.graph?.tickets ?? [];

  const refresh = (): Promise<void> => {
    // `setDirectory` and `reset` clear `inflight`, so any live promise belongs to this
    // directory and this generation.
    if (inflight) return inflight;
    const started = directory;
    const token = generation;
    let work!: Promise<void>;
    work = (async () => {
      // Suspend before touching locals: the promise is stored in `inflight` before the
      // load can settle synchronously, even when a loader throws without awaiting.
      await Promise.resolve();
      // An abandoned refresh must not start the loader for a directory the panel left.
      if (generation !== token || directory !== started) return;
      try {
        const graph = await options.load(started);
        if (generation !== token || directory !== started) return;
        snapshot = nextSnapshot(snapshot, { graph });
        // The map opens on the frontier, and a refresh keeps a choice the human made. A
        // map the human cleared stays clear, and a choice whose ticket is gone is no choice.
        const chosen = choice;
        const exists = chosen !== undefined && graph.tickets.some((ticket) => ticket.id === chosen);
        if (chosen !== undefined && !exists) {
          picked = false;
          choice = openPanelSelection(graph.tickets);
        } else if (!picked) {
          choice = openPanelSelection(graph.tickets);
        }
      } catch (cause) {
        if (generation !== token || directory !== started) return;
        const error = cause instanceof Error ? cause.message : String(cause);
        snapshot = nextSnapshot(snapshot, { error });
      } finally {
        if (inflight === work) inflight = undefined;
        if (generation === token && directory === started) notify();
      }
    })();
    inflight = work;
    return work;
  };

  return {
    panel: options.panel,
    directory: () => directory,
    snapshot: () => snapshot,
    tickets,
    selected: () => choice,
    picked: () => picked,
    pan: () => offset,
    zoom: () => zoomLevel,
    painted: () => frame,
    inFlight: () => inflight !== undefined,

    setDirectory(next) {
      if (next === directory) return false;
      directory = next;
      clear();
      notify();
      return true;
    },

    open() {
      resetVisit();
      notify();
    },

    reset() {
      clear();
      notify();
    },

    refresh,

    select(id) {
      picked = true;
      choice = id;
      notify();
    },

    move(painting, from, direction) {
      const next = from ? step(painting.hits, from, direction) : undefined;
      if (!next) return undefined;
      picked = true;
      choice = next;
      notify();
      return next;
    },

    currentId() {
      const id = choice;
      if (id && tickets().some((ticket) => ticket.id === id)) return id;
      return [...frontierOf(tickets())][0];
    },

    painting(view) {
      paintingCache.displayed = frame;
      return paintFor(paintingCache, tickets(), view);
    },

    setPan(pan) {
      offset = pan;
    },

    setZoom(zoom) {
      zoomLevel = zoom;
    },

    setPainted(painted) {
      frame = painted;
    },
  };
}

export interface PanelControllersOptions {
  readonly load: (directory: string) => Promise<MapGraph>;
  readonly onChange?: (controller: PanelController) => void;
}

export interface PanelControllers {
  /** Returns the controller for one panel/session identity, at the current directory. */
  get(directory: string, panel: string): PanelController;
  peek(panel: string): PanelController | undefined;
  /** Releases one panel's state and forgets it, so a later open starts fresh. */
  close(panel: string): void;
}

export function createPanelControllers(options: PanelControllersOptions): PanelControllers {
  const controllers = new Map<string, PanelController>();

  return {
    get(directory, panel) {
      const existing = controllers.get(panel);
      if (existing) {
        existing.setDirectory(directory);
        return existing;
      }
      const created = createPanelController({
        panel,
        directory,
        load: options.load,
        onChange: () => options.onChange?.(created),
      });
      controllers.set(panel, created);
      return created;
    },
    peek(panel) {
      return controllers.get(panel);
    },
    close(panel) {
      const controller = controllers.get(panel);
      if (!controller) return;
      controller.reset();
      controllers.delete(panel);
    },
  };
}

/**
 * One refresh tick for an open panel: follows the session's current directory first, so a
 * repository switch while the panel stays mounted resets the controller and loads the new
 * directory instead of polling the old one.
 */
export function refreshPanel(controller: PanelController, directory: string): Promise<void> {
  controller.setDirectory(directory);
  return controller.refresh();
}

/** Keys the map claims from the host while its panel is the live focused panel. */
export const MAP_KEYS: ReadonlySet<string> = new Set([
  "up",
  "left",
  "down",
  "right",
  "tab",
  "return",
  "enter",
  "r",
  "q",
  "escape",
]);

/** The slice of a host key event the lifecycle inspects and claims. */
export interface MapKeyEvent {
  readonly name?: string;
  preventDefault(): void;
  stopPropagation(): void;
}

/** The mounted host panel that keys and the refresh timer belong to. */
export interface LivePanel {
  readonly name: string;
  readonly sessionID: string;
  /** Read at event time: a focused dialog makes the host panel unfocused while mounted. */
  readonly focused: () => boolean;
}

export interface PanelLifecycleOptions {
  /** The slot name Wayfinder owns. */
  readonly panelName: string;
  readonly intervalMs: number;
  /** Subscribes to host key events and returns the detach function. */
  readonly attachKeys: (handler: (event: MapKeyEvent) => void) => () => void;
  /** Starts the refresh interval and returns the cancel function. */
  readonly schedule: (handler: () => void, ms: number) => () => void;
  /** Runs one claimed map key. */
  readonly onKey: (name: string) => void;
  /** One refresh tick for the live panel. */
  readonly onRefresh: () => void;
}

export interface PanelLifecycle {
  /** The host slot rendered a panel name; releases our binding for any other name. */
  slot(name: string): boolean;
  /**
   * Binds one key listener and one refresh timer to a mounted Wayfinder panel.
   * The returned release is idempotent and only releases this binding, not a newer one.
   */
  show(panel: LivePanel): () => boolean;
  /** Releases the live panel's resources; reports whether anything was live. */
  release(): boolean;
  /** Plugin cleanup: releases the live panel and ignores later binds in this generation. */
  dispose(): boolean;
}

export function createPanelLifecycle(options: PanelLifecycleOptions): PanelLifecycle {
  let live: LivePanel | undefined;
  let token = 0;
  let detach: (() => void) | undefined;
  let cancel: (() => void) | undefined;
  let disposed = false;

  const stop = (): boolean => {
    if (!live) return false;
    token++;
    live = undefined;
    const stopKeys = detach;
    const stopTimer = cancel;
    detach = undefined;
    cancel = undefined;
    stopKeys?.();
    stopTimer?.();
    return true;
  };

  const claim = (event: MapKeyEvent): boolean => {
    const panel = live;
    if (!panel || !panel.focused()) return false;
    const name = String(event.name ?? "");
    if (!MAP_KEYS.has(name)) return false;
    event.preventDefault();
    event.stopPropagation();
    options.onKey(name);
    return true;
  };

  return {
    slot(name) {
      if (name === options.panelName) return false;
      return stop();
    },

    show(panel) {
      if (disposed) return () => false;
      stop();
      const mine = ++token;
      live = panel;
      detach = options.attachKeys(claim);
      cancel = options.schedule(() => {
        if (live !== panel || token !== mine) return;
        options.onRefresh();
      }, options.intervalMs);
      return () => {
        if (live !== panel || token !== mine) return false;
        return stop();
      };
    },

    release() {
      return stop();
    },

    dispose() {
      disposed = true;
      return stop();
    },
  };
}
