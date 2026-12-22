/**
 * The OpenCode Desktop window half of Wayfinder.
 *
 * One panel per session, keyed by the session's workspace folder: it loads the map over
 * `gh` through the host Process service, draws the native card map, and owns pointer,
 * wheel and keyboard input while its root frame has focus.
 */

import plugin from "@opencode/plugin";
import { FIT_MARGIN, clampCamera, fitCamera, initialCamera, panCamera, revealCamera, zoomAt, zoomBy } from "./core/camera.ts";
import { defaultSelection, nextFrontier, stepTicket } from "./core/map-layout.ts";
import type { Direction } from "./core/nav.ts";
import { hitTicket } from "./core/view.ts";
import { renderPanel, ROOT_KEY, type PanelActions } from "./render.ts";
import { createGithubSource } from "./source.ts";
import {
  applyError,
  applyGraph,
  beginLoad,
  clearSelection,
  createState,
  needsRefresh,
  panelSizes,
  selectTicket,
  setCamera,
  type MapState,
} from "./state.ts";

const PANEL_ID = "map";

interface Press {
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  left: boolean;
  hitId?: string;
  moved: boolean;
}

interface Controller {
  directory: string;
  press?: Press;
  lastClick?: { id?: string; at: number };
  actions: PanelActions;
}

const DIRECTIONS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

function directoryKey(directory: string): string {
  return directory.length > 3 ? directory.replace(/[\\/]+$/, "") : directory;
}

function sameCamera(left: { x: number; y: number; zoom: number }, right: { x: number; y: number; zoom: number }): boolean {
  return Math.abs(left.x - right.x) < 0.01 && Math.abs(left.y - right.y) < 0.01 && Math.abs(left.zoom - right.zoom) < 0.0001;
}

export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout");
  const Process = ctx.GetService("Process");
  const System = ctx.GetService("System");
  const Toast = ctx.GetService("Toast");
  const Sessions = ctx.GetService("Sessions");
  const App = ctx.GetService("App");
  const Theme = ctx.GetService("Theme");

  const changed = ctx.CreateSignal();
  const source = createGithubSource(Process, App.Platform);
  const states = new Map<string, MapState>();
  const inflight = new Map<string, Promise<void>>();
  const controllers = new Map<string, Controller>();
  const openDirs = new Set<string>();

  const getState = (directory: string): MapState => {
    const key = directoryKey(directory);
    let state = states.get(key);
    if (!state) {
      state = createState(directory);
      states.set(key, state);
    }
    return state;
  };

  const setState = (directory: string, state: MapState) => {
    states.set(directoryKey(directory), state);
  };

  const refresh = (directory: string): Promise<void> => {
    const key = directoryKey(directory);
    const running = inflight.get(key);
    if (running) return running;
    const before = getState(directory);
    if (before.loading) return Promise.resolve();
    setState(directory, beginLoad(before));
    changed.Fire();
    const work = (async () => {
      try {
        const graph = await source.load(before.directory);
        const latest = getState(directory);
        setState(directory, applyGraph(latest, graph));
      } catch (cause) {
        const latest = getState(directory);
        setState(directory, applyError(latest, cause instanceof Error ? cause.message : String(cause)));
      } finally {
        inflight.delete(key);
        changed.Fire();
      }
    })();
    inflight.set(key, work);
    return work;
  };

  /**
   * Keeps the cached viewport and camera in step with the panel size. Rendering is
   * synchronous, so this only mutates plain state and lets the caller fire the redraw.
   */
  const prepare = (directory: string, width: number, height: number): MapState => {
    const current = getState(directory);
    const sizes = panelSizes(width, height, current);
    const viewport = sizes.stage;
    let state = current;
    const sameViewport =
      current.viewport !== undefined &&
      current.viewport.width === viewport.width &&
      current.viewport.height === viewport.height;
    if (state.layout) {
      if (!state.camera || !state.placed) {
        const selected = state.selected ? state.layout.byId.get(state.selected) : undefined;
        state = { ...state, viewport, camera: initialCamera(state.layout.bounds, selected, viewport), placed: true };
      } else {
        // A refreshed map can change bounds or shrink the stage; keep the camera within reach.
        const camera = clampCamera(state.camera, state.layout.bounds, viewport);
        state = sameCamera(camera, state.camera) && sameViewport ? { ...state, viewport } : { ...state, viewport, camera };
      }
    } else if (!sameViewport) {
      state = { ...state, viewport };
    }
    setState(directory, state);
    return state;
  };

  const controllerFor = (directory: string): Controller => {
    const key = directoryKey(directory);
    const existing = controllers.get(key);
    if (existing) return existing;

    const update = (mutator: (state: MapState) => MapState, fire = true) => {
      const next = mutator(getState(directory));
      setState(directory, next);
      if (fire) changed.Fire();
      return next;
    };

    const live = () => {
      const state = getState(directory);
      if (!state.layout || !state.camera || !state.viewport) return undefined;
      return { state, layout: state.layout, camera: state.camera, viewport: state.viewport };
    };

    const openTicket = (id: string) => {
      const state = getState(directory);
      const ticket = state.layout?.byId.get(id)?.ticket ?? state.graph?.tickets.find((entry) => entry.id === id);
      if (ticket?.url) System.OpenExternal(ticket.url);
    };

    const zoomAround = (factor: number, anchor?: { x: number; y: number }) => {
      const current = live();
      if (!current) return;
      const point = anchor ?? { x: current.viewport.width / 2, y: current.viewport.height / 2 };
      const next = clampCamera(zoomBy(current.camera, point, factor), current.layout.bounds, current.viewport);
      if (sameCamera(next, current.camera)) return;
      update((state) => setCamera({ ...state, hovered: undefined }, next));
    };

    const zoomTo = (zoom: number) => {
      const current = live();
      if (!current) return;
      const point = { x: current.viewport.width / 2, y: current.viewport.height / 2 };
      const next = clampCamera(zoomAt(current.camera, point, zoom), current.layout.bounds, current.viewport);
      if (sameCamera(next, current.camera)) return;
      update((state) => setCamera(state, next));
    };

    const fit = () => {
      const current = live();
      if (!current) return;
      const next = clampCamera(fitCamera(current.layout.bounds, current.viewport, FIT_MARGIN, 1), current.layout.bounds, current.viewport);
      update((state) => setCamera({ ...state, hovered: undefined }, next));
    };

    const select = (id: string | undefined) => {
      if (id && !getState(directory).layout?.byId.has(id)) return;
      update((state) => (id ? selectTicket(state, id) : clearSelection(state)));
    };

    const selectFromKeyboard = (id: string | undefined) => {
      if (!id) return;
      const current = live();
      if (!current) return;
      const node = current.layout.byId.get(id);
      if (!node) return;
      const camera = revealCamera(current.camera, node, current.layout.bounds, current.viewport);
      update((state) => {
        const selected = selectTicket(state, id);
        return sameCamera(camera, state.camera!) ? selected : setCamera(selected, camera);
      });
    };

    const hoverAt = (x: number, y: number) => {
      const current = live();
      if (!current) return;
      const hit = hitTicket(current.layout, current.camera, { x, y });
      const id = hit?.id;
      if ((getState(directory).hovered ?? undefined) === id) return;
      update((state) => ({ ...state, hovered: id }));
    };

    const pointerDown = (event: UiEvent) => {
      const current = live();
      if (!current) return;
      Layout.Focus(ROOT_KEY);
      const x = event.x ?? 0;
      const y = event.y ?? 0;
      const hit = hitTicket(current.layout, current.camera, { x, y });
      const left = event.button === undefined || event.button === "none" || event.button === "left";
      controller.press = {
        startX: x,
        startY: y,
        lastX: x,
        lastY: y,
        left,
        hitId: hit?.id,
        moved: false,
      };
    };

    const pointerMove = (event: UiEvent) => {
      const current = live();
      if (!current) return;
      const x = event.x ?? 0;
      const y = event.y ?? 0;
      const press = controller.press;
      if (press) {
        const dx = x - press.lastX;
        const dy = y - press.lastY;
        press.lastX = x;
        press.lastY = y;
        if (!press.moved && Math.max(Math.abs(x - press.startX), Math.abs(y - press.startY)) > 3) {
          press.moved = true;
          controller.lastClick = undefined;
        }
        if (press.moved) {
          const next = panCamera(current.camera, dx, dy, current.layout.bounds, current.viewport);
          update((state) => setCamera({ ...state, hovered: undefined }, next));
          return;
        }
      }
      hoverAt(x, y);
    };

    const pointerUp = (event: UiEvent) => {
      const press = controller.press;
      controller.press = undefined;
      if (!press) return;
      const x = event.x ?? press.lastX;
      const y = event.y ?? press.lastY;
      if (press.moved) {
        hoverAt(x, y);
        return;
      }
      if (!press.left) return;
      const id = press.hitId;
      const now = Date.now();
      const last = controller.lastClick;
      if (id && last && last.id === id && now - last.at <= 450) {
        controller.lastClick = undefined;
        update((state) => selectTicket(state, id));
        openTicket(id);
        return;
      }
      controller.lastClick = { id, at: now };
      update((state) => (id ? selectTicket(state, id) : clearSelection(state)));
      hoverAt(x, y);
    };

    const hover = (entered: boolean) => {
      if (entered) return;
      const state = getState(directory);
      if (state.hovered === undefined) return;
      update((next) => ({ ...next, hovered: undefined }));
    };

    const scroll = (event: UiEvent) => {
      const current = live();
      if (!current) return;
      const { camera, layout, viewport } = current;
      const anchor = {
        x: event.x ?? viewport.width / 2,
        y: event.y ?? viewport.height / 2,
      };
      const dx = event.dx ?? 0;
      const dy = event.dy ?? 0;
      if (dx === 0 && dy === 0) return;
      const precise = Boolean(event.precise);
      const modifier = Boolean(event.ctrl || event.meta);
      let next;
      if (!precise || modifier) {
        // A mouse notch zooms around the pointer; Ctrl/Cmd + a trackpad pinch does too.
        const factor = Math.exp(-dy * (precise ? 0.01 : 0.0018));
        if (!Number.isFinite(factor) || Math.abs(factor - 1) < 0.0001) return;
        next = clampCamera(zoomBy(camera, anchor, factor), layout.bounds, viewport);
      } else {
        // A plain two-finger scroll pans the map.
        next = panCamera(camera, -dx, -dy, layout.bounds, viewport);
      }
      if (sameCamera(next, camera)) return;
      update((state) => setCamera({ ...state, hovered: undefined }, next));
    };

    const onKey = (event: UiEvent) => {
      const name = event.keyName ?? "";
      const current = live();
      if (name === "r") {
        void refresh(directory);
        return;
      }
      if (!current) return;
      const { state, layout, viewport, camera } = current;
      const direction = DIRECTIONS[name];
      if (direction) {
        const from = state.selected;
        if (!from) {
          selectFromKeyboard(defaultSelection(layout));
          return;
        }
        selectFromKeyboard(stepTicket(layout, from, direction));
        return;
      }
      switch (name) {
        case "Tab":
        case "shift+Tab": {
          const backwards = name === "shift+Tab" || Boolean(event.shift);
          selectFromKeyboard(nextFrontier(layout, state.selected, backwards));
          return;
        }
        case "Enter":
          if (state.selected) openTicket(state.selected);
          return;
        case "f":
          fit();
          return;
        case "+":
        case "=":
          zoomAround(1.25);
          return;
        case "-":
          zoomAround(1 / 1.25);
          return;
        case "0":
          zoomTo(1);
          return;
        case "Escape":
          if (state.selected) select(undefined);
          else Layout.ClosePanel(PANEL_ID);
          return;
        case "q":
          Layout.ClosePanel(PANEL_ID);
          return;
        default:
          return;
      }
    };

    const actions: PanelActions = {
      refresh: () => void refresh(directory),
      openMap: () => {
        const url = getState(directory).graph?.url;
        if (url) System.OpenExternal(url);
      },
      zoom: (factor) => zoomAround(factor),
      resetZoom: () => zoomTo(1),
      fit,
      openTicket,
      select,
      pointerDown,
      pointerMove,
      pointerUp,
      hover,
      scroll,
      key: onKey,
    };

    const controller: Controller = { directory, actions };
    controllers.set(key, controller);
    return controller;
  };

  const activate = (directory: string) => {
    openDirs.add(directoryKey(directory));
    const state = getState(directory);
    if (needsRefresh(state)) void refresh(directory);
    task.defer(() => Layout.Focus(ROOT_KEY));
  };

  ctx.AddCommand({
    id: "open",
    title: "Wayfinder: Open map",
    description: "Show this repository's wayfinder map as a dependency graph",
    keywords: "wayfinder map graph tickets dependencies blockers",
    group: "Wayfinder",
    order: 20,
    slash: { name: "wayfinder" },
    requiresSession: true,
    run: () => {
      const session = Sessions.Routed();
      if (!session) {
        Toast.Info("Wayfinder", "Open a session first: the map lives in a session panel");
        return;
      }
      const directory = session.directory;
      openDirs.add(directoryKey(directory));
      Layout.OpenPanel(PANEL_ID);
      const state = getState(directory);
      if (needsRefresh(state)) void refresh(directory);
      task.defer(() => Layout.Focus(ROOT_KEY));
    },
  });

  ctx.AddPanel({
    id: PANEL_ID,
    title: "Wayfinder",
    description: "Dependency graph of this repository's wayfinder map",
    icon: "fork",
    order: 20,
    width: 760,
    wide: true,
    mobile: { title: "Wayfinder", order: 20, kind: "drawer", cached: true },
    onFocus: (props) => activate(props.directory),
    onClose: (props) => {
      openDirs.delete(directoryKey(props.directory));
    },
    render: (view, props) => {
      const state = prepare(props.directory, props.width, props.height);
      const controller = controllerFor(props.directory);
      const key = `${directoryKey(props.directory)}:${props.width}x${props.height}:${changed.Version()}`;
      return view.Memo("wayfinder-map", key, () => renderPanel(view, { state, width: props.width, height: props.height }, controller.actions));
    },
  });

  Theme.Changed.Connect(() => changed.Fire());

  const timer = setInterval(() => {
    const now = Date.now();
    for (const key of [...openDirs]) {
      const state = states.get(key);
      if (state && needsRefresh(state, now)) void refresh(state.directory);
    }
  }, 10_000);
  ctx.Disposing.Connect(() => clearInterval(timer));
});
