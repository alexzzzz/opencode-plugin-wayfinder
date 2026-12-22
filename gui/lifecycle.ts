/**
 * Per-directory lifetime of the Desktop map panel.
 *
 * The panel lifecycle owns the map state and controller for each normalized workspace
 * directory. Closing the last panel for a directory releases both; a load that settles
 * after that close is discarded instead of recreating entries. The store is pure and
 * host-free so these rules can be checked without Desktop.
 */

import type { MapGraph } from "./core/model.ts";
import {
  applyError,
  applyGraph,
  beginLoad,
  createState,
  type MapState,
} from "./state.ts";

/** Normalized workspace directory used as the key for panel state and controllers. */
export function directoryKey(directory: string): string {
  return directory.length > 3 ? directory.replace(/[\\/]+$/, "") : directory;
}

/** State and refresh access handed to a directory's controller. */
export interface StoreContext {
  /** The current state for this controller's directory. */
  state(): MapState;
  /** Applies a pure transition while this lifecycle entry is still live; undefined once released. */
  update(mutator: (state: MapState) => MapState, fire?: boolean): MapState | undefined;
  /** Refreshes this directory through the shared per-directory in-flight guard. */
  refresh(): Promise<void>;
  /** Asks the host to redraw. */
  fire(): void;
}

export interface PanelStoreOptions<TController> {
  load(directory: string): Promise<MapGraph>;
  createController(directory: string, ctx: StoreContext): TController;
  onChanged?: () => void;
}

export interface PanelStore<TController> {
  /** Marks a panel open for the directory; multiple owners can share one directory. */
  open(directory: string, owner: string): void;
  /** Closes an owner's panel and releases state/controller when no owner remains. */
  close(directory: string, owner: string): void;
  isOpen(directory: string): boolean;
  openDirectories(): string[];
  /** Returns the live state, creating it if the panel is being rendered for the first time. */
  ensureState(directory: string): MapState;
  peekState(directory: string): MapState | undefined;
  setState(directory: string, state: MapState, fire?: boolean): void;
  /** Returns the directory's controller, creating it on first use. */
  controller(directory: string): TController;
  peekController(directory: string): TController | undefined;
  /** Starts or joins a refresh for an open directory without recreating released state. */
  refresh(directory: string): Promise<void>;
  /** Applies a transition to an existing live state; returns undefined once released. */
  update(directory: string, mutator: (state: MapState) => MapState, fire?: boolean): MapState | undefined;
}

interface Entry<TController> {
  key: string;
  directory: string;
  state: MapState;
  controller?: TController;
  owners: Set<string>;
}

interface Inflight<TController> {
  entry: Entry<TController>;
  promise: Promise<void>;
}

export function createPanelStore<TController>(options: PanelStoreOptions<TController>): PanelStore<TController> {
  const entries = new Map<string, Entry<TController>>();
  const inflight = new Map<string, Inflight<TController>>();
  const fire = () => options.onChanged?.();

  const entryFor = (directory: string): Entry<TController> => {
    const key = directoryKey(directory);
    let entry = entries.get(key);
    if (!entry) {
      entry = { key, directory, state: createState(directory), owners: new Set() };
      entries.set(key, entry);
    }
    return entry;
  };

  const updateEntry = (
    entry: Entry<TController> | undefined,
    mutator: (state: MapState) => MapState,
    shouldFire: boolean,
  ): MapState | undefined => {
    if (!entry || entries.get(entry.key) !== entry) return undefined;
    entry.state = mutator(entry.state);
    if (shouldFire) fire();
    return entry.state;
  };

  const contextFor = (entry: Entry<TController>): StoreContext => ({
    state: () => entry.state,
    update: (mutator, shouldFire = true) => updateEntry(entry, mutator, shouldFire),
    refresh: () => refreshKey(entry.key),
    fire,
  });

  const refreshEntry = (key: string, entry: Entry<TController>): Promise<void> => {
    const existing = inflight.get(key);
    if (existing) {
      if (existing.entry === entry) return existing.promise;
      // A previous lifecycle's load is still running. Wait for its guard to clear,
      // discard its result, and then load the reopened entry without overlapping.
      return existing.promise.then(() => refreshKey(key));
    }
    if (entry.state.loading) return Promise.resolve();
    entry.state = beginLoad(entry.state);
    fire();
    const work = (async () => {
      try {
        const graph = await options.load(entry.state.directory);
        if (entries.get(key) !== entry) return;
        entry.state = applyGraph(entry.state, graph);
      } catch (cause) {
        if (entries.get(key) !== entry) return;
        entry.state = applyError(entry.state, cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (inflight.get(key)?.entry === entry) inflight.delete(key);
        if (entries.get(key) === entry) fire();
      }
    })();
    inflight.set(key, { entry, promise: work });
    return work;
  };

  const refreshKey = (key: string): Promise<void> => {
    const entry = entries.get(key);
    if (!entry) return Promise.resolve();
    return refreshEntry(key, entry);
  };

  return {
    open(directory, owner) {
      entryFor(directory).owners.add(owner);
    },
    close(directory, owner) {
      const key = directoryKey(directory);
      const entry = entries.get(key);
      if (!entry) return;
      entry.owners.delete(owner);
      if (entry.owners.size === 0) entries.delete(key);
    },
    isOpen(directory) {
      const entry = entries.get(directoryKey(directory));
      return entry !== undefined && entry.owners.size > 0;
    },
    openDirectories() {
      return [...entries.values()].filter((entry) => entry.owners.size > 0).map((entry) => entry.directory);
    },
    ensureState(directory) {
      return entryFor(directory).state;
    },
    peekState(directory) {
      return entries.get(directoryKey(directory))?.state;
    },
    setState(directory, state, shouldFire = true) {
      const entry = entries.get(directoryKey(directory));
      if (!entry) return;
      entry.state = state;
      if (shouldFire) fire();
    },
    controller(directory) {
      const entry = entryFor(directory);
      if (!entry.controller) entry.controller = options.createController(entry.directory, contextFor(entry));
      return entry.controller;
    },
    peekController(directory) {
      return entries.get(directoryKey(directory))?.controller;
    },
    refresh(directory) {
      return refreshKey(directoryKey(directory));
    },
    update(directory, mutator, shouldFire = true) {
      return updateEntry(entries.get(directoryKey(directory)), mutator, shouldFire);
    },
  };
}
