/**
 * Per-session state and refresh controller for the terminal map panel.
 *
 * The terminal host renders one panel at a time, but a map belongs to the session and
 * repository that opened it. Each panel identity owns its own snapshot, in-flight load,
 * selection, picked state, pan, zoom and last painting, so switching sessions never
 * paints another repository's map or joins another directory's load. Changing the
 * directory resets the state and makes any result still in flight stale; a result whose
 * directory or generation no longer matches is discarded instead of installed.
 *
 * Host-free on purpose: the TUI entry point passes a loader and a repaint callback, and
 * checks drive the same controller without a terminal or Solid.
 */

import { frontierOf, type Ticket } from "./layout.ts";
import type { MapGraph } from "./map.ts";
import { step, type Direction } from "./nav.ts";
import { NO_PAN, type Pan } from "./pan.ts";
import { nextSnapshot, openPanelSelection, type Snapshot } from "./panel.ts";
import type { CachedPainting, Painting } from "./render.ts";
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
  /** Called when state or selection changed and the host should repaint. */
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
  setPan(pan: Pan): void;
  setZoom(zoom: number): void;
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
  let inflight: Promise<void> | undefined;

  const notify = () => options.onChange?.();

  const clear = () => {
    generation++;
    snapshot = {};
    picked = false;
    choice = undefined;
    offset = NO_PAN;
    zoomLevel = DEFAULT_ZOOM;
    frame = undefined;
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
      picked = false;
      choice = undefined;
      offset = NO_PAN;
      zoomLevel = DEFAULT_ZOOM;
      frame = undefined;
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
