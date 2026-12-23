/**
 * Per-session TUI panel controller checks, without a terminal:
 * - opening repository B while repository A has a load in flight neither paints A's
 *   snapshot nor joins A's promise;
 * - switching directories discards A's old result, including an old error;
 * - arrow-key movement is a user pick that survives manual and automatic refreshes;
 * - a selected ticket that vanishes from the new graph clears picked state and falls
 *   back to a valid default selection.
 */

import { createPanelControllers, createPanelLifecycle, type MapKeyEvent } from "../src/controller.ts";
import type { Ticket, TicketType } from "../src/layout.ts";
import type { MapGraph } from "../src/map.ts";
import { paintMap } from "../src/render.ts";

const ticket = (id: string, title: string, type: TicketType, blockedBy: string[] = []): Ticket => ({
  id,
  title,
  type,
  status: "open",
  blockedBy,
});

const mapOf = (title: string, tickets: Ticket[]): MapGraph => ({
  id: `gh:${title}`,
  title,
  tickets,
  warnings: [],
});

const chain = (): Ticket[] => [
  { id: "t1", title: "Map", type: "map", status: "open", blockedBy: [] },
  ticket("t2", "Ready", "task"),
  ticket("t3", "Next", "task", ["t2"]),
];

const repoA = mapOf("repo-a", chain());
const repoB = mapOf("repo-b", [
  { id: "b1", title: "Map B", type: "map", status: "open", blockedBy: [] },
  ticket("b2", "Ready B", "task"),
]);

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(cause: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

// Two repositories, two in-flight loads: B starts empty and loads its own map without
// joining A's pending promise.
{
  const a = deferred<MapGraph>();
  const b = deferred<MapGraph>();
  const calls: string[] = [];
  const controllers = createPanelControllers({
    load: (directory) => {
      calls.push(directory);
      if (directory === "A") return a.promise;
      if (directory === "B") return b.promise;
      return Promise.reject(new Error(`unexpected directory ${directory}`));
    },
  });

  const controllerA = controllers.get("A", "session-a");
  const loadA = controllerA.refresh();
  await Promise.resolve();
  check("repository A starts one load for A", calls.length === 1 && calls[0] === "A" && controllerA.inFlight());

  const controllerB = controllers.get("B", "session-b");
  check(
    "repository B opens with no snapshot from A",
    controllerB.snapshot().graph === undefined && controllerB.selected() === undefined && controllerB.snapshot().error === undefined,
  );
  const loadB = controllerB.refresh();
  await Promise.resolve();
  check(
    "repository B starts its own load instead of joining A's promise",
    calls.length === 2 && calls[1] === "B" && loadB !== loadA && controllerB.inFlight(),
  );

  b.resolve(repoB);
  await loadB;
  check(
    "B's result paints B's map and B's default selection",
    controllerB.snapshot().graph === repoB && controllerB.selected() === "b2" && !controllerB.inFlight(),
  );
  check(
    "A stays unloaded while its own load is still in flight",
    controllerA.snapshot().graph === undefined && controllerA.snapshot().error === undefined && controllerA.inFlight(),
  );

  a.resolve(repoA);
  await loadA;
  check(
    "A's result paints A's map and A's default selection",
    controllerA.snapshot().graph === repoA && controllerA.selected() === "t2" && !controllerA.inFlight(),
  );
}

// Switching a panel's directory while the old directory's result is still pending clears
// the state, starts a fresh load for the new directory, and discards the stale result.
{
  const stale = deferred<MapGraph>();
  const fresh = deferred<MapGraph>();
  const calls: string[] = [];
  const controllers = createPanelControllers({
    load: (directory) => {
      calls.push(directory);
      return directory === "A" ? stale.promise : fresh.promise;
    },
  });

  const controller = controllers.get("A", "session-1");
  const oldLoad = controller.refresh();
  controller.setDirectory("B");
  check(
    "a directory change clears the snapshot, selection and picked state",
    controller.snapshot().graph === undefined &&
      controller.selected() === undefined &&
      controller.picked() === false &&
      controller.inFlight() === false,
  );
  const newLoad = controller.refresh();
  await Promise.resolve();
  check(
    "the new directory starts a fresh load rather than joining the old promise",
    calls.length === 2 && calls[1] === "B" && newLoad !== oldLoad && controller.inFlight(),
  );

  // The old directory answers first: nothing it carries may enter the new directory's state.
  stale.resolve(repoA);
  await oldLoad;
  check(
    "a late result from the old directory is discarded",
    controller.snapshot().graph === undefined &&
      controller.snapshot().error === undefined &&
      controller.selected() === undefined &&
      controller.inFlight(),
  );

  fresh.resolve(repoB);
  await newLoad;
  check(
    "the new directory's own result becomes the current map",
    controller.snapshot().graph === repoB && controller.selected() === "b2" && !controller.inFlight(),
  );
}

// A stale failure from the old directory is discarded too instead of showing an error for
// the new directory.
{
  const stale = deferred<MapGraph>();
  const fresh = deferred<MapGraph>();
  const controllers = createPanelControllers({
    load: (directory) => (directory === "A" ? stale.promise : fresh.promise),
  });
  const controller = controllers.get("A", "session-1");
  const oldLoad = controller.refresh();
  controller.setDirectory("B");
  const newLoad = controller.refresh();
  stale.reject(new Error("A is offline"));
  await oldLoad;
  check(
    "a late failure from the old directory leaves the new map clean",
    controller.snapshot().graph === undefined && controller.snapshot().error === undefined && controller.inFlight(),
  );
  fresh.resolve(repoB);
  await newLoad;
  check("the new directory's map still loads after the stale failure", controller.snapshot().graph === repoB);
}

// Arrow movement marks the selection picked; manual and automatic refreshes both keep it.
{
  let current = repoA;
  const controllers = createPanelControllers({ load: () => Promise.resolve(current) });
  const controller = controllers.get("A", "session-1");
  await controller.refresh();
  check("a fresh map selects the default frontier ticket", controller.selected() === "t2" && !controller.picked());

  const painting = paintMap(controller.tickets(), {
    width: 80,
    height: 30,
    title: current.title,
    selected: controller.selected() ?? "",
    zoom: controller.zoom(),
  });
  const moved = controller.move(painting, controller.selected(), "right");
  check(`arrow movement selects the block to the right (got ${moved ?? "none"})`, moved === "t3");
  check("arrow movement marks the selection as picked", controller.selected() === "t3" && controller.picked());

  // A manual refresh: a new graph object with the same tickets.
  current = mapOf("repo-a", chain());
  await controller.refresh();
  check(
    "a manual refresh keeps the arrow-picked ticket",
    controller.selected() === "t3" && controller.picked() && controller.snapshot().graph === current,
  );

  // An automatic refresh uses the same path: another graph object with the same tickets.
  current = mapOf("repo-a", chain());
  await controller.refresh();
  check(
    "an automatic refresh also keeps the arrow-picked ticket",
    controller.selected() === "t3" && controller.picked() && controller.snapshot().graph === current,
  );
}

// When the picked ticket disappears from the new graph, picked state is cleared and a
// valid default selection is chosen.
{
  let current = mapOf("repo-a", chain());
  const controllers = createPanelControllers({ load: () => Promise.resolve(current) });
  const controller = controllers.get("A", "session-1");
  await controller.refresh();
  const painting = paintMap(controller.tickets(), {
    width: 80,
    height: 30,
    title: current.title,
    selected: controller.selected() ?? "",
    zoom: controller.zoom(),
  });
  controller.move(painting, controller.selected(), "right");
  check("the picked ticket is selected before the map changes", controller.selected() === "t3" && controller.picked());

  current = mapOf("repo-a", [
    { id: "t1", title: "Map", type: "map", status: "open", blockedBy: [] },
    ticket("t2", "Ready", "task"),
    ticket("t4", "Replacement", "task", ["t2"]),
  ]);
  await controller.refresh();
  check(
    `a vanished picked ticket falls back to a valid default and clears picked (got ${controller.selected() ?? "none"} picked=${controller.picked()})`,
    controller.selected() === "t2" && controller.picked() === false && controller.snapshot().graph === current,
  );
}

// A manual `open()` starts a fresh visit: selection returns to the default and the picked
// flag, pan and zoom reset.
{
  const controllers = createPanelControllers({ load: () => Promise.resolve(repoA) });
  const controller = controllers.get("A", "session-1");
  await controller.refresh();
  const painting = paintMap(controller.tickets(), {
    width: 80,
    height: 30,
    title: repoA.title,
    selected: controller.selected() ?? "",
    zoom: controller.zoom(),
  });
  controller.move(painting, controller.selected(), "right");
  controller.setPan({ x: 12, y: -4 });
  controller.setZoom(2);
  controller.open();
  check(
    "opening the map resets selection, picked state, pan and zoom",
    controller.selected() === undefined &&
      controller.picked() === false &&
      controller.pan().x === 0 &&
      controller.pan().y === 0 &&
      controller.zoom() === 1,
  );
}

// Panel lifecycle: keys and the refresh timer belong to the live, focused Wayfinder panel.
// The host gives tests a key subscription and a timer scheduler instead of a terminal.
{
  const mapKeys = ["up", "left", "down", "right", "tab", "return", "enter", "r", "q", "escape"];
  let keyHandler: ((event: MapKeyEvent) => void) | undefined;
  let attaches = 0;
  let detaches = 0;
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  let schedules = 0;
  let cancels = 0;
  const pressed: string[] = [];
  let refreshes = 0;

  const lifecycle = createPanelLifecycle({
    panelName: "wayfinder",
    intervalMs: 1000,
    attachKeys(handler) {
      attaches++;
      keyHandler = handler;
      return () => {
        if (keyHandler === handler) keyHandler = undefined;
        detaches++;
      };
    },
    schedule(handler) {
      schedules++;
      const id = nextTimer++;
      timers.set(id, handler);
      return () => {
        if (timers.delete(id)) cancels++;
      };
    },
    onKey(name) {
      pressed.push(name);
    },
    onRefresh() {
      refreshes++;
    },
  });

  const hostKey = (name: string, via?: (event: MapKeyEvent) => void) => {
    let prevented = false;
    let stopped = false;
    const event: MapKeyEvent = {
      name,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    };
    if (via) via(event);
    else keyHandler?.(event);
    return { prevented, stopped };
  };
  const hostOwnsAllMapKeys = () => mapKeys.every((name) => !hostKey(name).prevented && !hostKey(name).stopped);

  let focused = true;
  const panel = { name: "wayfinder", sessionID: "session-1", focused: () => focused };
  check("a closed panel starts with no key listener and no refresh timer", attaches === 0 && keyHandler === undefined && timers.size === 0);

  const release = lifecycle.show(panel);
  check(
    "showing the panel binds exactly one key listener and one refresh timer",
    attaches === 1 && keyHandler !== undefined && schedules === 1 && timers.size === 1,
  );
  check(
    "every map key is claimed and dispatched while the panel is live and focused",
    mapKeys.every((name) => {
      const result = hostKey(name);
      return result.prevented && result.stopped;
    }) && pressed.join(",") === mapKeys.join(","),
  );
  const foreign = hostKey("a");
  check("a key the map does not own stays with the host", !foreign.prevented && !foreign.stopped && pressed.length === mapKeys.length);
  [...timers.values()][0]!();
  check("the live timer ticks one refresh", refreshes === 1);

  // A focused dialog keeps its keys while the Wayfinder panel stays mounted and focused=false.
  focused = false;
  const dialogClaimed = mapKeys.filter((name) => hostKey(name).prevented || hostKey(name).stopped);
  check(
    "a focused dialog keeps every map key while the panel remains mounted",
    dialogClaimed.length === 0 && pressed.length === mapKeys.length && keyHandler !== undefined && timers.size === 1,
  );
  focused = true;
  check("the map takes its keys back when focus returns", hostKey("down").prevented && pressed.at(-1) === "down");

  // Host-side close: the host drops the panel and its slot cleanup releases the binding.
  const staleKeyHandler = keyHandler!;
  const staleTimer = [...timers.values()][0]!;
  const pressesBeforeClose = pressed.length;
  const refreshesBeforeClose = refreshes;
  check("closing the live panel reports that it released the binding", release() === true);
  check(
    "host-side close detaches the key listener and clears the refresh timer",
    keyHandler === undefined && timers.size === 0 && detaches === 1 && cancels === 1,
  );
  check("after host-side close every map key reaches the host again", hostOwnsAllMapKeys());
  staleKeyHandler({ name: "q", preventDefault() {}, stopPropagation() {} });
  staleTimer();
  check(
    "stale key and timer callbacks from the closed panel neither dispatch nor refresh",
    pressed.length === pressesBeforeClose && refreshes === refreshesBeforeClose,
  );
  check("calling the old release a second time does nothing", release() === false && detaches === 1 && cancels === 1);

  // Slot replacement: the host renders another panel name into the same slot.
  const replaced = lifecycle.show(panel);
  check("reopening after host-side close binds one listener and one timer", keyHandler !== undefined && timers.size === 1);
  check("rendering another panel name in the slot releases Wayfinder's binding", lifecycle.slot("other-plugin") === true);
  check(
    "slot replacement detaches keys and clears the timer",
    keyHandler === undefined && timers.size === 0 && replaced() === false,
  );
  check("after slot replacement every map key reaches the host again", hostOwnsAllMapKeys());
  check("rendering the Wayfinder name does not bind resources by itself", lifecycle.slot("wayfinder") === false && keyHandler === undefined && timers.size === 0);

  // Reopen: closing and opening the panel again starts exactly one live binding and one timer.
  const firstOpen = lifecycle.show(panel);
  const firstTimer = [...timers.values()][0]!;
  firstOpen();
  const secondOpen = lifecycle.show(panel);
  const secondTimer = [...timers.values()][0]!;
  const refreshCount = refreshes;
  const pressCount = pressed.length;
  check(
    "reopening the panel leaves exactly one live key listener and one live timer",
    keyHandler !== undefined && timers.size === 1 && detaches === cancels,
  );
  secondTimer();
  firstTimer();
  check("only the reopened panel's timer refreshes the map", refreshes === refreshCount + 1);
  check("the reopened panel claims map keys once", hostKey("r").prevented && pressed.length === pressCount + 1);
  const replacementOpen = lifecycle.show(panel);
  const replacementCount = pressed.length;
  secondOpen();
  check(
    "a stale release from the previous mount does not unbind the new mount",
    keyHandler !== undefined && timers.size === 1 && hostKey("tab").prevented && pressed.length === replacementCount + 1,
  );
  replacementOpen();

  // Disposal: plugin cleanup clears the timer and detaches the key listener.
  const disposed = lifecycle.show(panel);
  check("the panel binds before plugin disposal", keyHandler !== undefined && timers.size === 1);
  const staleDisposedKey = keyHandler!;
  const staleDisposedTimer = [...timers.values()][0]!;
  const disposedPresses = pressed.length;
  const disposedRefreshes = refreshes;
  check("plugin disposal reports that it released the live panel", lifecycle.dispose() === true);
  check(
    "plugin disposal clears the refresh interval and detaches the key listener",
    keyHandler === undefined && timers.size === 0 && disposed() === false,
  );
  check("after disposal every map key reaches the host again", hostOwnsAllMapKeys());
  staleDisposedKey({ name: "q", preventDefault() {}, stopPropagation() {} });
  staleDisposedTimer();
  check(
    "disposed key and timer callbacks neither dispatch nor refresh",
    pressed.length === disposedPresses && refreshes === disposedRefreshes,
  );
  const afterDispose = lifecycle.show(panel);
  check(
    "a disposed lifecycle refuses later binds",
    afterDispose() === false && keyHandler === undefined && timers.size === 0,
  );
}

// A fresh plugin setup after disposal starts exactly one binding and one timer again.
{
  let keyHandler: ((event: MapKeyEvent) => void) | undefined;
  let attaches = 0;
  let timers = 0;
  let refreshes = 0;
  const lifecycle = createPanelLifecycle({
    panelName: "wayfinder",
    intervalMs: 1000,
    attachKeys(handler) {
      attaches++;
      keyHandler = handler;
      return () => {
        if (keyHandler === handler) keyHandler = undefined;
      };
    },
    schedule() {
      timers++;
      return () => {
        timers--;
      };
    },
    onKey() {},
    onRefresh() {
      refreshes++;
    },
  });
  const panel = { name: "wayfinder", sessionID: "session-1", focused: () => true };
  lifecycle.show(panel);
  lifecycle.dispose();
  const reloaded = createPanelLifecycle({
    panelName: "wayfinder",
    intervalMs: 1000,
    attachKeys(handler) {
      attaches++;
      keyHandler = handler;
      return () => {
        if (keyHandler === handler) keyHandler = undefined;
      };
    },
    schedule() {
      timers++;
      return () => {
        timers--;
      };
    },
    onKey() {},
    onRefresh() {
      refreshes++;
    },
  });
  reloaded.show(panel);
  const claimed = hostKeyWith(keyHandler, "up");
  check(
    "reopening after plugin disposal leaves exactly one key binding and one timer",
    attaches === 2 && keyHandler !== undefined && timers === 1 && claimed,
  );
}

function hostKeyWith(handler: ((event: MapKeyEvent) => void) | undefined, name: string): boolean {
  let prevented = false;
  handler?.({ name, preventDefault: () => (prevented = true), stopPropagation: () => {} });
  return prevented;
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
