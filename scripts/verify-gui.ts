/**
 * Headless checks for the desktop GUI half of Wayfinder. No window, no host and no
 * network: the geometry, camera, state transitions, GitHub argument builder and manifest
 * are all plain modules, so a regression in any of them fails here before Desktop runs.
 */

import { readFileSync } from "node:fs";
import { GRAPHQL, graphqlArgs, parseGithubMap, type GithubPayload } from "../gui/core/github.ts";
import {
  BOUNDS_PAD,
  CARD_MIN_H,
  PAD_Y,
  arrowHead,
  cardHeight,
  defaultSelection,
  edgePath,
  glyphOf,
  layoutMap,
  nextFrontier,
  stepTicket,
  wrapTitle,
} from "../gui/core/map-layout.ts";
import type { MapGraph } from "../gui/core/model.ts";
import { displayWidth } from "../src/width.ts";
import {
  FIT_MARGIN,
  MAX_ZOOM,
  MIN_ZOOM,
  clampCamera,
  fitCamera,
  initialCamera,
  panCamera,
  revealCamera,
  viewToWorld,
  worldToView,
  zoomAt,
  zoomBy,
  type Viewport,
} from "../gui/core/camera.ts";
import { MARK_ZOOM, boxRect, hitTicket, markRect } from "../gui/core/view.ts";
import { REFRESH_MS, refreshPollMs } from "../gui/core/refresh.ts";
import { createPanelStore, directoryKey, type StoreContext } from "../gui/lifecycle.ts";
import {
  BANNER_H,
  HEADER_H,
  LEGEND_H,
  applyError,
  applyGraph,
  beginLoad,
  clearSelection,
  createState,
  needsRefresh,
  panelSizes,
  selectTicket,
  setCamera,
} from "../gui/state.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

/** Collinear overlaps between recorded segments of distinct jump wires. */
const segmentOverlaps = (layout: ReturnType<typeof layoutMap>): string[] => {
  const problems: string[] = [];
  const jumps = layout.edges.filter((edge) => edge.jump);
  for (const edge of jumps) {
    if (!edge.segments.length) problems.push(`${edge.key} has no recorded segments`);
    for (const segment of edge.segments) {
      if (segment.axis === "horizontal" && Math.abs(segment.from.y - segment.to.y) > 0.01) {
        problems.push(`${edge.key} has a non-horizontal horizontal segment`);
      }
      if (segment.axis === "vertical" && Math.abs(segment.from.x - segment.to.x) > 0.01) {
        problems.push(`${edge.key} has a non-vertical riser`);
      }
    }
  }
  for (let i = 0; i < jumps.length; i++) {
    for (let j = i + 1; j < jumps.length; j++) {
      const a = jumps[i]!;
      const b = jumps[j]!;
      for (const sa of a.segments) {
        for (const sb of b.segments) {
          if (sa.axis !== sb.axis) continue;
          if (sa.axis === "horizontal") {
            if (Math.abs(sa.from.y - sb.from.y) > 0.01) continue;
            const start = Math.max(Math.min(sa.from.x, sa.to.x), Math.min(sb.from.x, sb.to.x));
            const end = Math.min(Math.max(sa.from.x, sa.to.x), Math.max(sb.from.x, sb.to.x));
            if (end - start > 0.01) problems.push(`${a.key} and ${b.key} share horizontal run on row ${sa.from.y}`);
          } else {
            if (Math.abs(sa.from.x - sb.from.x) > 0.01) continue;
            const start = Math.max(Math.min(sa.from.y, sa.to.y), Math.min(sb.from.y, sb.to.y));
            const end = Math.min(Math.max(sa.from.y, sa.to.y), Math.max(sb.from.y, sb.to.y));
            if (end - start > 0.01) problems.push(`${a.key} and ${b.key} share vertical riser on column ${sa.from.x}`);
          }
        }
      }
    }
  }
  return problems;
};

const ticket = (id: number, title: string, extras: Partial<MapGraph["tickets"][number]> = {}) => ({
  id: `gh:${id}`,
  title,
  type: "task" as const,
  status: "open" as const,
  blockedBy: [] as string[],
  url: `https://example.test/issues/${id}`,
  ...extras,
});

const sample: MapGraph = {
  id: "gh:100",
  title: "Desktop map",
  url: "https://example.test/issues/100",
  warnings: ["#10 labels truncated: 2 of 3 returned"],
  tickets: [
    ticket(100, "Desktop map", { type: "map" }),
    ticket(1, "Research native canvas primitives"),
    ticket(2, "Prototype the card layout on a real map", { type: "prototype", status: "closed", outcome: "completed", blockedBy: ["gh:1"] }),
    ticket(3, "Old palette experiment", { type: "grilling", status: "closed", outcome: "dropped" }),
    ticket(4, "Build the native desktop panel", { blockedBy: ["gh:2"] }),
    ticket(5, "Wire keyboard navigation", { assignee: "alexzzzz", blockedBy: ["gh:2"] }),
    ticket(6, "Add shortcuts for pan and zoom", { blockedBy: ["gh:4", "gh:5"] }),
    ticket(7, "Publish the GUI part", { blockedBy: ["gh:6", "gh:1"] }),
    ticket(8, "Explore local markdown", { type: "research" }),
    ticket(9, "Long title that has to wrap over several lines so the card grows taller instead of wider", { blockedBy: ["gh:4", "gh:8"] }),
  ],
};

// The TUI layout is shared with the desktop; keep the shape and labels stable.
check("glyphOf gives every state its own mark", new Set(["ready", "claimed", "blocked", "done", "dropped", "map"].map((s) => glyphOf(s as never))).size === 6);

// Title wrapping: greedy words, long words split, height follows lines with a floor.
const wrapped = wrapTitle("one two three four five six seven eight nine ten eleven", 12);
check("wrapTitle keeps every word", wrapped.join(" ").split(/\s+/).join(" ") === "one two three four five six seven eight nine ten eleven");
check("wrapTitle keeps lines within the width", wrapped.every((line) => line.length <= 12));
check("a long word is split instead of clipped", wrapTitle("abcdefghijklmnop", 6).join("") === "abcdefghijklmnop");
check("cardHeight has a minimum", cardHeight([""]) === CARD_MIN_H);
check("cardHeight grows per wrapped line", cardHeight(["a", "b", "c", "d"]) > cardHeight(["a"]));

// Title wrapping measures grapheme clusters and display width, not UTF-16 units.
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const emoji = "🚀";
const emojiLines = wrapTitle(emoji.repeat(8), 5);
check(
  "emoji wrapping keeps whole glyphs on every line",
  emojiLines.join("") === emoji.repeat(8) && emojiLines.length > 1 && emojiLines.every((line) => line.length > 0 && !loneSurrogate.test(line)),
);
check("emoji wrapping counts wide glyphs as two columns", emojiLines.every((line) => [...line].length * 2 <= 5));
const family = "🧑‍💻";
const familyLines = wrapTitle(`ab${family}cd`, 4);
check(
  "a ZWJ emoji cluster is never split across lines",
  familyLines.join("") === `ab${family}cd` && familyLines.some((line) => line.includes(family)) && familyLines.every((line) => !/\u200D$/u.test(line) && !/^\u200D/u.test(line)),
);
const mixedEmojiLines = wrapTitle(`aaaa${emoji.repeat(3)}bbbb`, 6);
check(
  "mixed emoji wrapping keeps every line free of half a surrogate pair",
  mixedEmojiLines.join("") === `aaaa${emoji.repeat(3)}bbbb` && mixedEmojiLines.every((line) => !loneSurrogate.test(line)),
);
const cjkTitle = "地图".repeat(16);
const cjkLines = wrapTitle(cjkTitle);
check(
  "CJK titles wrap by display width without losing characters",
  cjkLines.join("") === cjkTitle && cjkLines.length >= 2 && cjkLines.every((line) => [...line].length * 2 <= 28),
);

const layout = layoutMap(sample);
check("layout draws one card per work ticket, not the map issue", layout.nodes.length === sample.tickets.length - 1);
check("the map issue is counted separately", layout.counts.map === 1);
check("ready, blocked, claimed, done and dropped states appear", layout.counts.ready === 3 && layout.counts.blocked === 3 && layout.counts.claimed === 1 && layout.counts.done === 1 && layout.counts.dropped === 1);
const preservedWarning = "source warning preserved under the map";
const warnedState = applyGraph(createState("G:/repo"), { ...sample, warnings: [preservedWarning] });
check(
  "the loaded map preserves a source warning under the map",
  warnedState.warnings.filter((warning) => warning === preservedWarning).length === 1 &&
    layoutMap({ ...sample, warnings: [] }).warnings.length === 0,
);
check("the frontier holds the open unblocked unclaimed tickets", layout.frontier.has("gh:1") && layout.frontier.has("gh:8") && layout.frontier.has("gh:4") && !layout.frontier.has("gh:6") && !layout.frontier.has("gh:5"));
check("columns are ordered left to right by dependency", (layout.byId.get("gh:2")?.layer ?? -1) > (layout.byId.get("gh:1")?.layer ?? 99));
check("a dependency edge is routed for each cross-column blocker", layout.edges.length === 9);

// Card geometry: fixed width, ordered columns, no overlap.
for (const node of layout.nodes) {
  check(`${node.id} keeps the fixed card width`, node.w === 240);
  check(
    `${node.id} wraps its title within the card width`,
    node.lines.length >= 1 && node.lines.every((line) => displayWidth(line) <= 28),
  );
  check(`${node.id} keeps at least the minimum card height`, node.h >= CARD_MIN_H);
}
const longNode = layout.byId.get("gh:9")!;
const oneLineNode = layout.byId.get("gh:3")!;
check("the long-title card wraps to four lines and grows to the 113 title height", longNode.lines.length === 4 && longNode.h === 113);
check("a one-line title card keeps the minimum 68 height", oneLineNode.lines.length === 1 && oneLineNode.h === 68);
let overlap = false;
for (let i = 0; i < layout.nodes.length; i++) {
  for (let j = i + 1; j < layout.nodes.length; j++) {
    const a = layout.nodes[i]!;
    const b = layout.nodes[j]!;
    if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) overlap = true;
  }
}
check("no two cards overlap", !overlap);

// Dense ports: a blocker with 29 dependents and a ticket blocked by 30 tickets.
// Cards grow to hold every port inside their padding, and wires never leave the card.
{
  const fanGraph: MapGraph = {
    id: "gh:1",
    title: "Dense ports",
    warnings: [],
    tickets: [
      ticket(1, "Map", { type: "map" }),
      ticket(2, "Hub"),
      ...Array.from({ length: 29 }, (_, index) =>
        ticket(3 + index, index % 3 === 0 ? "A deliberately long title that wraps onto several lines in the card" : `Dependent ${index + 1}`, {
          blockedBy: ["gh:2"],
        }),
      ),
      ticket(32, "Receiver", {
        blockedBy: Array.from({ length: 30 }, (_, index) => `gh:${33 + index}`),
      }),
      ...Array.from({ length: 30 }, (_, index) => ticket(33 + index, index % 4 === 0 ? "Mixed tall title that wraps over more than one line of a card" : `Blocker ${index + 1}`)),
    ],
  };
  const fan = layoutMap(fanGraph);
  let portsInside = true;
  let spacingOk = true;
  const startsByNode = new Map<string, number[]>();
  const endsByNode = new Map<string, number[]>();
  for (const edge of fan.edges) {
    const from = fan.byId.get(edge.from)!;
    const to = fan.byId.get(edge.to)!;
    if (edge.start.x !== from.x + from.w || edge.end.x !== to.x) portsInside = false;
    if (edge.start.y < from.y + PAD_Y - 0.01 || edge.start.y > from.y + from.h - PAD_Y + 0.01) portsInside = false;
    if (edge.end.y < to.y + PAD_Y - 0.01 || edge.end.y > to.y + to.h - PAD_Y + 0.01) portsInside = false;
    startsByNode.set(edge.from, [...(startsByNode.get(edge.from) ?? []), edge.start.y]);
    endsByNode.set(edge.to, [...(endsByNode.get(edge.to) ?? []), edge.end.y]);
  }
  for (const ys of [...startsByNode.values(), ...endsByNode.values()]) {
    const sorted = [...ys].sort((a, b) => a - b);
    for (let index = 1; index < sorted.length; index++) {
      if (sorted[index]! - sorted[index - 1]! < 8 - 0.01) spacingOk = false;
    }
  }
  let fanOverlap = false;
  for (let i = 0; i < fan.nodes.length; i++) {
    for (let j = i + 1; j < fan.nodes.length; j++) {
      const a = fan.nodes[i]!;
      const b = fan.nodes[j]!;
      if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) fanOverlap = true;
    }
  }
  const hub = fan.byId.get("gh:2")!;
  const receiver = fan.byId.get("gh:32")!;
  check("a 29-dependent fan and a 30-blocker ticket lay out every wire port", fan.edges.length === 59);
  check("every dense wire port stays inside its card padding", portsInside);
  check("dense ports keep a readable minimum spacing", spacingOk);
  check("dense fan and blocker cards grow to the literal heights their ports need", hub.h === 258 && receiver.h === 266);
  check("dense fan cards do not overlap", !fanOverlap);
}

// CJK and emoji titles in a layout: wrapped lines and card height come from the same measurement.
{
  const cjkGraph: MapGraph = {
    id: "gh:1",
    title: "CJK",
    warnings: [],
    tickets: [ticket(1, "Map", { type: "map" }), ticket(2, "地图地图地图地图地图地图地图地图地图地图地图地图地图地图地图地图")],
  };
  const cjkLayout = layoutMap(cjkGraph);
  const cjkNode = cjkLayout.byId.get("gh:2")!;
  check(
    "a CJK card wraps to three lines at literal widths and grows to the 96 title height",
    cjkNode.lines.join("") === cjkGraph.tickets[1]!.title &&
      cjkNode.lines.length === 3 &&
      cjkNode.h === 96 &&
      cjkNode.lines.map((line) => displayWidth(line)).join(",") === "28,28,8",
  );

  const emojiGroup = emoji.repeat(3);
  const emojiTitle = Array.from({ length: 6 }, () => emojiGroup).join(" ");
  const emojiGraph: MapGraph = {
    id: "gh:1",
    title: "Emoji",
    warnings: [],
    tickets: [ticket(1, "Map", { type: "map" }), ticket(2, emojiTitle)],
  };
  const emojiLayout = layoutMap(emojiGraph);
  const emojiNode = emojiLayout.byId.get("gh:2")!;
  check(
    "an emoji layout title wraps across lines with whole glyphs on both lines and the 79 title height",
    emojiNode.lines.length === 2 &&
      emojiNode.h === 79 &&
      emojiNode.lines.join(" ") === emojiTitle &&
      emojiNode.lines.every(
        (line) => line.length > 0 && !loneSurrogate.test(line) && line.split(" ").every((word) => word === emojiGroup) && line.includes(emoji),
      ) &&
      emojiNode.lines.map((line) => displayWidth(line)).join(",") === "27,13",
  );
}

// Bounds contain every card and wire with padding.
const inside = (x: number, y: number) =>
  x >= layout.bounds.minX && x <= layout.bounds.maxX && y >= layout.bounds.minY && y <= layout.bounds.maxY;
let pointsInside = true;
for (const node of layout.nodes) {
  if (!inside(node.x, node.y) || !inside(node.x + node.w, node.y + node.h)) pointsInside = false;
}
for (const edge of layout.edges) {
  for (const point of edge.points) if (!inside(point.x, point.y)) pointsInside = false;
}
check("bounds enclose every card and wire", pointsInside);
check("bounds keep the padding", layout.bounds.minX <= -BOUNDS_PAD + 1 && layout.bounds.maxX >= 240 + BOUNDS_PAD - 1);

// Wires: start on the right port of the blocker and end on the left port of the blocked.
let portsValid = true;
let jumps = 0;
let curves = 0;
for (const edge of layout.edges) {
  const from = layout.byId.get(edge.from)!;
  const to = layout.byId.get(edge.to)!;
  if (edge.start.x !== from.x + from.w || edge.end.x !== to.x) portsValid = false;
  if (edge.start.y < from.y || edge.start.y > from.y + from.h) portsValid = false;
  if (edge.end.y < to.y || edge.end.y > to.y + to.h) portsValid = false;
  if (edge.toLayer <= edge.fromLayer) portsValid = false;
  if (edge.jump) jumps++;
  else curves++;
}
check("every wire starts and ends on a card port", portsValid);
check("adjacent wires are curves and long wires are jumps", curves > 0 && jumps > 0);

// Jump corridors must not pass through the middle of any intermediate card.
let clearCorridors = true;
for (const edge of layout.edges) {
  if (!edge.jump) continue;
  for (let layer = edge.fromLayer + 1; layer < edge.toLayer; layer++) {
    for (const card of layout.layers[layer] ?? []) {
      for (let index = 1; index < edge.points.length - 1; index++) {
        const a = edge.points[index]!;
        const b = edge.points[index + 1]!;
        if (Math.abs(a.y - b.y) > 0.01) continue;
        const minX = Math.min(a.x, b.x);
        const maxX = Math.max(a.x, b.x);
        if (maxX < card.x || minX > card.x + card.w) continue;
        if (a.y > card.y && a.y < card.y + card.h) clearCorridors = false;
      }
    }
  }
}
check("jump corridors avoid intermediate cards", clearCorridors);

// Three jumps across the same columns must use separate rows and riser lanes.
{
  const probeGraph: MapGraph = {
    id: "gh:100",
    title: "Three-jump probe",
    warnings: [],
    tickets: [
      ticket(100, "Three-jump probe", { type: "map" }),
      ticket(1, "A"),
      ticket(2, "B", { blockedBy: ["gh:1"] }),
      ticket(3, "C", { blockedBy: ["gh:2", "gh:1"] }),
      ticket(4, "D", { blockedBy: ["gh:3", "gh:2", "gh:1"] }),
    ],
  };
  const probe = layoutMap(probeGraph);
  const probeJumps = probe.edges.filter((edge) => edge.jump);
  const probeOverlaps = segmentOverlaps(probe);
  let probeClear = true;
  for (const edge of probeJumps) {
    for (let layer = edge.fromLayer + 1; layer < edge.toLayer; layer++) {
      for (const card of probe.layers[layer] ?? []) {
        for (let index = 1; index < edge.points.length - 1; index++) {
          const a = edge.points[index]!;
          const b = edge.points[index + 1]!;
          if (Math.abs(a.y - b.y) > 0.01) continue;
          const minX = Math.min(a.x, b.x);
          const maxX = Math.max(a.x, b.x);
          if (maxX < card.x || minX > card.x + card.w) continue;
          if (a.y > card.y && a.y < card.y + card.h) probeClear = false;
        }
      }
    }
  }
  check("the probe graph routes three jump wires", probeJumps.length === 3);
  check("three-jump probe: no two jump wires share a horizontal segment or vertical riser", probeOverlaps.length === 0);
  check("three-jump probe: jump corridors still avoid intermediate cards", probeClear);
  check("the sample map has no overlapping jump wire segments", segmentOverlaps(layout).length === 0);
}

// SVG path and arrowhead for each wire stay finite and point at the target.
let pathsValid = true;
for (const edge of layout.edges) {
  const toView = (point: { x: number; y: number }) => worldToView({ x: 10, y: 20, zoom: 1.2 }, point);
  const path = edgePath(edge, toView);
  if (!path.startsWith("M ") || /NaN|Infinity/.test(path)) pathsValid = false;
  if (!edge.jump && !path.includes(" C ")) pathsValid = false;
  const head = arrowHead(edge, toView, 8);
  if (head.length !== 4 || head.some((pair) => pair.some((v) => !Number.isFinite(v)))) pathsValid = false;
  const tip = toView(edge.end);
  if (Math.hypot(head[0]![0]! - tip.x, head[0]![1]! - tip.y) > 0.01) pathsValid = false;
}
check("edge paths and arrowheads are finite and aimed at the target", pathsValid);

// Edge labels at a dense fan-out stay readable instead of stacking on one another.
{
  const labelGraph: MapGraph = {
    id: "gh:1",
    title: "Labels",
    warnings: [],
    tickets: [
      ticket(1, "Map", { type: "map" }),
      ticket(2, "Selected hub"),
      ...Array.from({ length: 8 }, (_, index) => ticket(3 + index, `Dependent ${index + 1}`, { blockedBy: ["gh:2"] })),
    ],
  };
  const labelLayout = layoutMap(labelGraph);
  const edges = labelLayout.edges as Array<(typeof labelLayout.edges)[number] & { labelVisible?: boolean; labelRect?: { x: number; y: number; w: number; h: number } }>;
  const visible = edges.filter((edge) => edge.labelVisible === true && edge.labelRect !== undefined);
  let labelOverlap = false;
  for (let i = 0; i < visible.length; i++) {
    for (let j = i + 1; j < visible.length; j++) {
      const a = visible[i]!.labelRect!;
      const b = visible[j]!.labelRect!;
      if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) labelOverlap = true;
    }
  }
  check("a dense fan has placed edge labels", visible.length >= 4 && edges.every((edge) => typeof edge.labelVisible === "boolean"));
  check("dense hot edge labels never overlap", !labelOverlap);
  check(
    "visible edge labels stay inside the map bounds",
    visible.every((edge) => {
      const rect = edge.labelRect!;
      return rect.x >= labelLayout.bounds.minX && rect.x + rect.w <= labelLayout.bounds.maxX && rect.y >= labelLayout.bounds.minY && rect.y + rect.h <= labelLayout.bounds.maxY;
    }),
  );
  const again = layoutMap(labelGraph);
  check(
    "edge label positions are stable between renders",
    again.edges.every((edge, index) => edge.labelAt.x === labelLayout.edges[index]!.labelAt.x && edge.labelAt.y === labelLayout.edges[index]!.labelAt.y),
  );

  const burstGraph: MapGraph = {
    ...labelGraph,
    tickets: [ticket(1, "Map", { type: "map" }), ticket(2, "Hub"), ...Array.from({ length: 30 }, (_, index) => ticket(3 + index, `Leaf ${index}`, { blockedBy: ["gh:2"] }))],
  };
  const burst = layoutMap(burstGraph);
  const burstVisible = burst.edges.filter((edge) => edge.labelVisible);
  let burstOverlap = false;
  for (let i = 0; i < burstVisible.length; i++) {
    for (let j = i + 1; j < burstVisible.length; j++) {
      const a = burstVisible[i]!.labelRect!;
      const b = burstVisible[j]!.labelRect!;
      if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) burstOverlap = true;
    }
  }
  check(
    "labels that cannot fit on free rows are dropped instead of overlapping",
    burstVisible.length > 0 && burstVisible.length < burst.edges.length && !burstOverlap && burstVisible.every((edge) => edge.labelRect !== undefined),
  );
}

// Hit testing and keyboard navigation use the same geometry.
{
  const node = layout.byId.get("gh:4")!;
  const camera = { x: 0, y: 0, zoom: 1 };
  const rect = boxRect(node, camera);
  check("hitTicket hits a card", hitTicket(layout, camera, { x: rect.x + 5, y: rect.y + 5 })?.id === "gh:4");
  check("hitTicket misses empty space", hitTicket(layout, camera, { x: layout.bounds.maxX - 2, y: layout.bounds.maxY - 2 }) === undefined);
  check("defaultSelection starts on a ready ticket", layout.frontier.has(defaultSelection(layout) ?? ""));
}

// View-space hit testing: full cards at box zoom and compact chips below 72%.
{
  const node = layout.byId.get("gh:4")!;
  const boxCam = { x: 100, y: 80, zoom: 1 };
  const box = boxRect(node, boxCam);
  check("a box-level hit selects the card under the point", hitTicket(layout, boxCam, { x: box.x + 5, y: box.y + 5 })?.id === "gh:4");

  const markCam = { x: 100, y: 80, zoom: MARK_ZOOM - 0.12 };
  const chip = markRect(node, markCam);
  check("a compact chip hit selects its ticket", hitTicket(layout, markCam, { x: chip.x + chip.w / 2, y: chip.y + chip.h / 2 })?.id === "gh:4");
  const footprint = boxRect(node, markCam);
  const oldCardSpace = { x: footprint.x + 2, y: footprint.y + 2 };
  check(
    "the old full-card footprint outside the chip selects nothing",
    !(oldCardSpace.x >= chip.x && oldCardSpace.x <= chip.x + chip.w && oldCardSpace.y >= chip.y && oldCardSpace.y <= chip.y + chip.h) &&
      hitTicket(layout, markCam, oldCardSpace) === undefined,
  );
  check(
    "empty space around a compact chip selects nothing",
    hitTicket(layout, markCam, { x: chip.x - 4, y: chip.y + chip.h / 2 }) === undefined &&
      hitTicket(layout, markCam, { x: chip.x + chip.w + 4, y: chip.y + chip.h / 2 }) === undefined &&
      hitTicket(layout, markCam, { x: chip.x + chip.w / 2, y: chip.y - 4 }) === undefined &&
      hitTicket(layout, markCam, { x: chip.x + chip.w / 2, y: chip.y + chip.h + 4 }) === undefined,
  );
  const thresholdCam = { x: 100, y: 80, zoom: MARK_ZOOM };
  const thresholdBox = boxRect(node, thresholdCam);
  check("at 72% zoom the full card is the hit target", hitTicket(layout, thresholdCam, { x: thresholdBox.x + 2, y: thresholdBox.y + 2 })?.id === "gh:4");
}

// Frontier cycling wraps in both directions.
{
  const first = nextFrontier(layout, undefined);
  const second = nextFrontier(layout, first);
  const back = nextFrontier(layout, first, true);
  check("nextFrontier visits ready tickets and wraps around", Boolean(first && second && first !== second && back));
  check("nextFrontier wraps from the first back to the last", nextFrontier(layout, first, true) !== first || layout.frontier.size === 1);
}

// A map with long jumps across dense columns exercises the corridor fallback.
{
  const dense: MapGraph = {
    id: "gh:1",
    title: "Dense",
    warnings: [],
    tickets: [
      ticket(1, "Map", { type: "map" }),
      ticket(2, "A1"),
      ticket(3, "A2"),
      ticket(4, "A3", { blockedBy: ["gh:2"] }),
      ticket(5, "A4", { blockedBy: ["gh:3"] }),
      ticket(6, "B1", { blockedBy: ["gh:4"] }),
      ticket(7, "B2", { blockedBy: ["gh:5"] }),
      ticket(8, "C1", { blockedBy: ["gh:6"] }),
      ticket(9, "Jump far", { blockedBy: ["gh:2", "gh:8"] }),
    ],
  };
  const denseLayout = layoutMap(dense);
  let denseClear = true;
  for (const edge of denseLayout.edges) {
    if (!edge.jump) continue;
    for (let layer = edge.fromLayer + 1; layer < edge.toLayer; layer++) {
      for (const card of denseLayout.layers[layer] ?? []) {
        for (const point of edge.points) {
          if (point.x > card.x && point.x < card.x + card.w && point.y > card.y && point.y < card.y + card.h) denseClear = false;
        }
      }
    }
  }
  check("a dense map routes every jump through a clear row", denseLayout.edges.some((e) => e.jump) && denseClear);
  check("a dense map has no overlapping jump wire segments", segmentOverlaps(denseLayout).length === 0);
}

// Navigation moves along the geometry in each direction, with exact expected ids.
{
  check("arrow right from gh:1 selects gh:2", stepTicket(layout, "gh:1", "right") === "gh:2");
  check("arrow left from gh:2 selects gh:1", stepTicket(layout, "gh:2", "left") === "gh:1");
  check("arrow down from gh:2 selects gh:4", stepTicket(layout, "gh:2", "down") === "gh:4");
  check("arrow down from gh:4 selects gh:8", stepTicket(layout, "gh:4", "down") === "gh:8");
  check("arrow up from gh:4 selects gh:5", stepTicket(layout, "gh:4", "up") === "gh:5");
  check("arrow left from gh:9 selects gh:4", stepTicket(layout, "gh:9", "left") === "gh:4");
  check("arrow right from gh:9 selects gh:7", stepTicket(layout, "gh:9", "right") === "gh:7");
  check("arrow up from gh:9 selects gh:6", stepTicket(layout, "gh:9", "up") === "gh:6");
  check("arrow down from gh:9 selects gh:8", stepTicket(layout, "gh:9", "down") === "gh:8");
  check("arrow left outside the map edge returns undefined", stepTicket(layout, "gh:1", "left") === undefined);
  check("arrow right outside the map edge returns undefined", stepTicket(layout, "gh:7", "right") === undefined);
  check("arrow up outside the map edge returns undefined", stepTicket(layout, "gh:5", "up") === undefined);
  check("arrow down outside the map edge returns undefined", stepTicket(layout, "gh:8", "down") === undefined);
}

// Camera: inverse transforms, anchored zoom, fit, clamp and pan.
{
  const camera = { x: 40, y: -15, zoom: 1.35 };
  const world = { x: 123, y: 456 };
  const roundTrip = viewToWorld(camera, worldToView(camera, world));
  check("worldToView and viewToWorld are inverses", Math.abs(roundTrip.x - world.x) < 1e-6 && Math.abs(roundTrip.y - world.y) < 1e-6);

  const anchor = { x: 300, y: 200 };
  const before = viewToWorld(camera, anchor);
  const zoomed = zoomAt(camera, anchor, 2.1);
  const after = viewToWorld(zoomed, anchor);
  check("zoomAt keeps the anchored world point fixed", Math.abs(before.x - after.x) < 1e-6 && Math.abs(before.y - after.y) < 1e-6);
  check("zoomAt clamps to the zoom range", zoomAt(camera, anchor, 99).zoom === MAX_ZOOM && zoomAt(camera, anchor, 0.001).zoom === MIN_ZOOM);
  check("zoomBy rejects invalid factors", zoomBy(camera, anchor, 0) === camera && zoomBy(camera, anchor, Number.NaN) === camera);

  const viewport: Viewport = { width: 900, height: 600 };
  const fit = fitCamera(layout.bounds, viewport);
  check("fit never zooms past 100%", fit.zoom <= 1);
  const fitTopLeft = worldToView(fit, { x: layout.bounds.minX, y: layout.bounds.minY });
  const fitBottomRight = worldToView(fit, { x: layout.bounds.maxX, y: layout.bounds.maxY });
  check("fit keeps the bounds inside the margin", fit.zoom <= MIN_ZOOM || (
    fitTopLeft.x >= FIT_MARGIN - 0.01 &&
    fitBottomRight.x <= viewport.width - FIT_MARGIN + 0.01 &&
    fitTopLeft.y >= FIT_MARGIN - 0.01 &&
    fitBottomRight.y <= viewport.height - FIT_MARGIN + 0.01
  ));
  const smallGraph: MapGraph = {
    id: "gh:1",
    title: "Small",
    warnings: [],
    tickets: [ticket(1, "Map", { type: "map" }), ticket(2, "One small card")],
  };
  const small = layoutMap(smallGraph);
  const smallFit = initialCamera(small.bounds, small.byId.get("gh:2"), { width: 1400, height: 900 });
  check("a readable map opens fitted at no more than 1x", smallFit.zoom <= 1 && smallFit.zoom >= 0.72);

  const selected = layout.byId.get("gh:4")!;
  const initial = initialCamera(layout.bounds, selected, viewport);
  check("a large map opens at 100% or fitted", initial.zoom >= 0.72);
  if (initial.zoom === 1) {
    const center = worldToView(initial, { x: selected.x + selected.w / 2, y: selected.y + selected.h / 2 });
    check("the large map opens centred on its selection", Math.abs(center.x - viewport.width / 2) < 1 && Math.abs(center.y - viewport.height / 2) < 1);
  }

  const clamped = clampCamera({ x: 1e6, y: -1e6, zoom: 1 }, layout.bounds, viewport);
  const visibleTopLeft = worldToView(clamped, { x: layout.bounds.minX, y: layout.bounds.minY });
  const visibleBottomRight = worldToView(clamped, { x: layout.bounds.maxX, y: layout.bounds.maxY });
  check("clampCamera keeps the map in reach", visibleBottomRight.x >= 0 && visibleTopLeft.y <= viewport.height && visibleTopLeft.x <= viewport.width && visibleBottomRight.y >= 0);
  const panned = panCamera({ x: 0, y: 0, zoom: 1 }, 10, -5, layout.bounds, viewport);
  check("panCamera returns a finite clamped camera", Number.isFinite(panned.x) && Number.isFinite(panned.y));
  const degenerate = clampCamera({ x: 12, y: 34, zoom: 1 }, layout.bounds, { width: 0, height: 0 });
  check("clampCamera survives a zero-sized viewport", Number.isFinite(degenerate.x) && Number.isFinite(degenerate.y));

  // Reveal moves the camera only as far as needed, never changing zoom.
  const revealViewport: Viewport = { width: 900, height: 600 };
  const revealBounds = { minX: -500, minY: -500, maxX: 1500, maxY: 1500, width: 2000, height: 2000 };
  const revealStart = { x: 0, y: 0, zoom: 1 };
  const visibleCard = { x: 400, y: 300, w: 100, h: 60 };
  const stayed = revealCamera(revealStart, visibleCard, revealBounds, revealViewport);
  check("reveal leaves an already visible card and camera untouched", stayed.x === revealStart.x && stayed.y === revealStart.y && stayed.zoom === revealStart.zoom);

  const leftCard = { x: -200, y: 300, w: 100, h: 60 };
  const leftReveal = revealCamera(revealStart, leftCard, revealBounds, revealViewport);
  const leftTopLeft = worldToView(leftReveal, { x: leftCard.x, y: leftCard.y });
  check(
    "reveal brings a card left of the stage to the margin with no zoom change",
    Math.abs(leftTopLeft.x - FIT_MARGIN) < 1e-6 && leftReveal.y === revealStart.y && leftReveal.zoom === revealStart.zoom,
  );

  const rightCard = { x: 1000, y: 300, w: 100, h: 60 };
  const rightReveal = revealCamera(revealStart, rightCard, revealBounds, revealViewport);
  const rightEdge = worldToView(rightReveal, { x: rightCard.x + rightCard.w, y: rightCard.y });
  check(
    "reveal brings a card right of the stage to the margin with no zoom change",
    Math.abs(rightEdge.x - (revealViewport.width - FIT_MARGIN)) < 1e-6 && rightReveal.y === revealStart.y && rightReveal.zoom === revealStart.zoom,
  );

  const aboveCard = { x: 400, y: -200, w: 100, h: 60 };
  const aboveReveal = revealCamera(revealStart, aboveCard, revealBounds, revealViewport);
  const aboveTop = worldToView(aboveReveal, { x: aboveCard.x, y: aboveCard.y });
  check(
    "reveal brings a card above the stage to the margin with no zoom change",
    Math.abs(aboveTop.y - FIT_MARGIN) < 1e-6 && aboveReveal.x === revealStart.x && aboveReveal.zoom === revealStart.zoom,
  );

  const belowCard = { x: 400, y: 1400, w: 100, h: 60 };
  const belowReveal = revealCamera(revealStart, belowCard, revealBounds, revealViewport);
  const belowBottom = worldToView(belowReveal, { x: belowCard.x, y: belowCard.y + belowCard.h });
  check(
    "reveal brings a card below the stage to the margin with no zoom change",
    Math.abs(belowBottom.y - (revealViewport.height - FIT_MARGIN)) < 1e-6 && belowReveal.x === revealStart.x && belowReveal.zoom === revealStart.zoom,
  );

  const smallBounds = { minX: 0, minY: 0, maxX: 300, maxY: 200, width: 300, height: 200 };
  const smallCard = { x: 50, y: 50, w: 100, h: 60 };
  const smallView = { x: 300, y: 200, zoom: 1 };
  const smallStayed = revealCamera(smallView, smallCard, smallBounds, revealViewport);
  check("reveal leaves a map smaller than the stage where it is", smallStayed.x === smallView.x && smallStayed.y === smallView.y && smallStayed.zoom === smallView.zoom);
}

// State transitions: selection and last map survive refreshes, errors keep the old map.
{
  let state = createState("G:/repo");
  check("a fresh state wants a refresh", needsRefresh(state));
  state = beginLoad(state);
  check("loading suppresses a duplicate refresh", state.loading && !needsRefresh(state));
  const loaded = applyGraph(state, sample);
  check("applying a graph builds the layout and defaults the selection", Boolean(loaded.layout) && loaded.selected !== undefined && loaded.loadedAt !== undefined);
  check("applying a graph clears a stale error", loaded.error === undefined);
  check("applyGraph reports combined source and layout warnings", loaded.warnings.some((w) => w.includes("truncated")) && loaded.warnings.length >= layout.warnings.length + 1);
  const withError = applyError(beginLoad(loaded), "gh failed");
  check("an error keeps the last map and selection", withError.layout === loaded.layout && withError.selected === loaded.selected && withError.error === "gh failed" && !withError.loading);
  const selected = selectTicket(loaded, "gh:6");
  check("selectTicket records the human's choice", selected.selected === "gh:6" && selected.picked);
  const refreshed = applyGraph(beginLoad(selected), sample);
  check("a refresh keeps a still-existing choice", refreshed.selected === "gh:6" && refreshed.picked);
  const droppedGraph: MapGraph = { ...sample, tickets: sample.tickets.filter((t) => t.id !== "gh:6") };
  const dropped = applyGraph(beginLoad(refreshed), droppedGraph);
  check("a refresh drops a vanished selection and re-defaults", dropped.selected !== "gh:6" && dropped.selected !== undefined && dropped.picked === false);
  {
    const selectionBefore = setCamera(selectTicket(applyGraph(createState("G:/repo"), sample), "gh:6"), {
      x: -1000.8,
      y: 248.65,
      zoom: 1.3,
    });
    const revealViewport = { width: 900, height: 800 };
    const revealed = applyGraph(beginLoad({ ...selectionBefore, viewport: revealViewport }), droppedGraph);
    const defaultId = revealed.selected;
    const defaultNode = defaultId ? revealed.layout?.byId.get(defaultId) : undefined;
    const topLeft = defaultNode && revealed.camera ? worldToView(revealed.camera, { x: defaultNode.x, y: defaultNode.y }) : undefined;
    const bottomRight = defaultNode && revealed.camera ? worldToView(revealed.camera, { x: defaultNode.x + defaultNode.w, y: defaultNode.y + defaultNode.h }) : undefined;
    check(
      "a refresh that drops the selected ticket reveals the new default without changing zoom",
      defaultId !== undefined &&
        defaultNode !== undefined &&
        topLeft !== undefined &&
        bottomRight !== undefined &&
        revealed.camera?.zoom === selectionBefore.camera?.zoom &&
        topLeft.x >= FIT_MARGIN - 0.01 &&
        bottomRight.x <= revealViewport.width - FIT_MARGIN + 0.01 &&
        topLeft.y >= FIT_MARGIN - 0.01 &&
        bottomRight.y <= revealViewport.height - FIT_MARGIN + 0.01,
    );

    const visibleBefore = setCamera(selectTicket(applyGraph(createState("G:/repo"), sample), "gh:6"), { x: 100, y: 100, zoom: 1 });
    const wideViewport = { width: 2000, height: 800 };
    const visibleAfter = applyGraph(beginLoad({ ...visibleBefore, viewport: wideViewport }), droppedGraph);
    check(
      "a refresh reveal leaves an already visible default and the user's pan untouched",
      visibleAfter.camera?.x === 100 && visibleAfter.camera?.y === 100 && visibleAfter.camera?.zoom === 1 && visibleAfter.selected !== "gh:6",
    );
  }
  const cleared = clearSelection(loaded);
  const afterClear = applyGraph(beginLoad(cleared), sample);
  check("a human clearing the selection survives a refresh", afterClear.selected === undefined && afterClear.picked);
  const timed = { ...loaded, loadedAt: 1000 };
  check("needsRefresh waits for the interval", !needsRefresh(timed, 1000 + REFRESH_MS - 1) && needsRefresh(timed, 1000 + REFRESH_MS));
  check(
    "Desktop refresh polling is derived from the shared refresh interval",
    refreshPollMs() === refreshPollMs(REFRESH_MS) &&
      refreshPollMs(REFRESH_MS) === 10_000 &&
      refreshPollMs(REFRESH_MS) < REFRESH_MS &&
      refreshPollMs(6_000) === 2_000 &&
      refreshPollMs(0) === 1,
  );
  const cleanState = applyGraph(createState("G:/repo"), { ...sample, warnings: [] });
  const sizeWithBanner = panelSizes(760, 700, withError);
  const sizeClean = panelSizes(760, 700, { ...cleanState, layout: layoutMap({ ...sample, warnings: [] }) });
  check("an error banner takes room from the stage", sizeClean.banner === 0 && sizeWithBanner.banner === BANNER_H && sizeClean.stage.height - sizeWithBanner.stage.height === BANNER_H);
  check("panel chrome heights stay fixed", sizeClean.header === HEADER_H && sizeClean.detail > 0 && sizeClean.legend === LEGEND_H);
  check("a narrow panel switches to compact chrome", panelSizes(400, 700, loaded).compact && !sizeClean.compact);
  state = setCamera({ ...loaded, hovered: "gh:4" }, { x: 1, y: 2, zoom: 1.5 });
  check("setCamera marks the view placed and clears stale hover", state.camera?.zoom === 1.5 && state.placed && state.hovered === undefined);
}

// Panel lifecycle: close releases per-directory state and controller, late results
// are discarded, reopen loads fresh state, and refreshes never overlap per directory.
{
  type FakeController = { directory: string; ctx?: StoreContext };
  const calls: Array<{ resolve: (graph: MapGraph) => void; reject: (error: Error) => void }> = [];
  let loads = 0;
  const store = createPanelStore<FakeController>({
    load: () => {
      loads++;
      return new Promise<MapGraph>((resolve, reject) => {
        calls.push({ resolve, reject });
      });
    },
    createController: (directory, ctx) => ({ directory, ctx }),
  });

  check(
    "directoryKey normalizes trailing separators",
    directoryKey("G:/repo///") === "G:/repo" && directoryKey("G:\\repo\\") === "G:\\repo" && directoryKey("/") === "/",
  );

  store.open("G:/repo/", "session-1");
  const firstState = store.ensureState("G:/repo");
  const firstController = store.controller("G:/repo");
  check(
    "opening a directory creates state and controller under its normalized key",
    store.isOpen("G:/repo") &&
      store.openDirectories().length === 1 &&
      store.peekState("G:/repo") === firstState &&
      store.peekController("G:/repo") === firstController,
  );

  const firstLoad = store.refresh("G:/repo");
  check("the first refresh starts one load and marks the state loading", loads === 1 && store.peekState("G:/repo")?.loading === true);
  const duplicate = store.refresh("G:/repo");
  check("a refresh while one is in flight is shared, not overlapped", loads === 1 && duplicate === firstLoad);

  store.close("G:/repo/", "session-1");
  check(
    "closing the panel releases its state and controller",
    !store.isOpen("G:/repo") &&
      store.openDirectories().length === 0 &&
      store.peekState("G:/repo") === undefined &&
      store.peekController("G:/repo") === undefined,
  );
  check(
    "updates through a released controller or store return undefined without recreating state",
    firstController.ctx?.update((state) => selectTicket(state, "gh:1")) === undefined &&
      store.update("G:/repo", (state) => selectTicket(state, "gh:1")) === undefined &&
      store.peekState("G:/repo") === undefined,
  );

  calls[0]!.resolve(sample);
  await firstLoad;
  check(
    "a load finishing after close discards its result without recreating state",
    store.peekState("G:/repo") === undefined && store.peekController("G:/repo") === undefined,
  );

  // A late failure after close must not recreate released state either.
  store.open("G:/repo", "session-1");
  const failingLoad = store.refresh("G:/repo");
  store.close("G:/repo", "session-1");
  calls[1]!.reject(new Error("late failure"));
  await failingLoad;
  check("a late failure after close does not recreate released state", store.peekState("G:/repo") === undefined);

  // Reopening creates a fresh state/controller and loads again.
  store.open("G:/repo", "session-1");
  const reopenedState = store.ensureState("G:/repo");
  const reopenedController = store.controller("G:/repo");
  check(
    "reopening creates fresh state and controller",
    reopenedState !== firstState && reopenedController !== firstController && reopenedState.graph === undefined,
  );
  const reopenedLoad = store.refresh("G:/repo");
  check("reopening starts a fresh load", loads === 3 && calls.length === 3);
  calls[2]!.resolve({ ...sample, warnings: [] });
  await reopenedLoad;
  const loaded = store.peekState("G:/repo")!;
  check(
    "the reopened load fills fresh state and clears loading",
    loaded.graph?.warnings.length === 0 && loaded.loading === false && loaded.error === undefined && loaded.selected !== undefined,
  );

  // Selection transitions through the live store: pick survives refresh, clear stays cleared, errors keep last map.
  store.update("G:/repo", (state) => selectTicket(state, "gh:6"));
  const pickedLoad = store.refresh("G:/repo");
  calls[3]!.resolve(sample);
  await pickedLoad;
  check("a human selection survives a refresh through the store", store.peekState("G:/repo")?.selected === "gh:6");
  store.update("G:/repo", (state) => clearSelection(state));
  const clearedLoad = store.refresh("G:/repo");
  calls[4]!.resolve(sample);
  await clearedLoad;
  check(
    "a human-cleared selection stays cleared through a refresh",
    store.peekState("G:/repo")?.selected === undefined && store.peekState("G:/repo")?.picked === true,
  );
  const failedRefresh = store.refresh("G:/repo");
  calls[5]!.reject(new Error("gh offline"));
  await failedRefresh;
  const failedState = store.peekState("G:/repo")!;
  check(
    "a failed refresh keeps the last map and clears loading",
    failedState.graph !== undefined && failedState.error === "gh offline" && failedState.loading === false,
  );
  const recovered = store.refresh("G:/repo");
  calls[6]!.resolve(sample);
  await recovered;
  check(
    "a later successful refresh clears the error",
    store.peekState("G:/repo")?.error === undefined && store.peekState("G:/repo")?.graph !== undefined,
  );

  // Two open panels sharing a directory keep state alive until the last one closes.
  store.open("G:/repo/", "session-2");
  const shared = store.peekState("G:/repo");
  store.close("G:/repo", "session-1");
  check("closing one of two panels keeps shared state alive", store.isOpen("G:/repo") && store.peekState("G:/repo") === shared);
  store.close("G:/repo/", "session-2");
  check("closing the last panel releases shared state", !store.isOpen("G:/repo") && store.peekState("G:/repo") === undefined);

  // Reopening while the previous lifecycle's load is still in flight waits and does not overlap.
  store.open("G:/repo", "session-3");
  const staleLoad = store.refresh("G:/repo");
  check("a refresh starts for the open panel", loads === 8 && calls.length === 8);
  store.close("G:/repo", "session-3");
  store.open("G:/repo", "session-3");
  const freshState = store.ensureState("G:/repo");
  const queuedLoad = store.refresh("G:/repo");
  check(
    "reopening during a stale load waits and does not overlap",
    loads === 8 && freshState.loading === false && freshState.graph === undefined,
  );
  calls[7]!.resolve(sample);
  await staleLoad;
  const waitingState = store.peekState("G:/repo");
  check(
    "the stale result is discarded and the queued load starts",
    waitingState?.graph === undefined && waitingState?.loading === true && loads === 9 && calls.length === 9,
  );
  calls[8]!.resolve({ ...sample, title: "Fresh map" });
  await queuedLoad;
  const reloaded = store.peekState("G:/repo");
  check(
    "the queued load fills the reopened state",
    reloaded !== undefined && reloaded.graph?.title === "Fresh map" && !reloaded.loading,
  );
  store.close("G:/repo", "session-3");
  check("closing after the queued load releases the reopened state", store.peekState("G:/repo") === undefined);
}

// GitHub request arguments and parser shared with the TUI.
{
  const args = graphqlArgs({ owner: "acme", repo: "widgets", mapNumber: 7 });
  check("graphqlArgs is one GraphQL request", args[0] === "api" && args[1] === "graphql" && args.includes(`query=${GRAPHQL}`));
  check("graphqlArgs passes owner, repo and number", args.includes("owner=acme") && args.includes("repo=widgets") && args.includes("n=7"));
  const payload: GithubPayload = {
    data: {
      repository: {
        issue: {
          number: 7,
          title: "Map",
          state: "OPEN",
          url: "https://example.test/issues/7",
          subIssues: {
            totalCount: 2,
            nodes: [
              {
                number: 1,
                title: "First",
                state: "OPEN",
                url: "https://example.test/issues/1",
                labels: { totalCount: 1, nodes: [{ name: "wayfinder:task" }] },
                assignees: { totalCount: 0, nodes: [] },
                blockedBy: { totalCount: 0, nodes: [] },
              },
              {
                number: 2,
                title: "Second",
                state: "CLOSED",
                stateReason: "COMPLETED",
                url: "https://example.test/issues/2",
                labels: { totalCount: 1, nodes: [{ name: "wayfinder:task" }] },
                assignees: { totalCount: 0, nodes: [] },
                blockedBy: { totalCount: 1, nodes: [{ number: 1, state: "OPEN" }] },
              },
            ],
          },
        },
      },
    },
  };
  const parsed = parseGithubMap(payload, 7, "acme/widgets");
  check("parseGithubMap reads the map issue and its tickets", parsed.id === "gh:7" && parsed.tickets.length === 3);
  check("parseGithubMap keeps blockers and closed outcomes", parsed.tickets.find((t) => t.id === "gh:2")?.outcome === "completed" && parsed.tickets.find((t) => t.id === "gh:2")?.blockedBy.includes("gh:1") === true);
  const invalid = (() => {
    try {
      parseGithubMap({ errors: [{ message: "boom" }] }, 7, "acme/widgets");
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return "";
  })();
  check("parseGithubMap surfaces GraphQL errors", invalid === "boom");
}

// Manifest: its version follows package.json and its entry exists.
{
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string; exports: Record<string, unknown> };
  const toml = readFileSync(new URL("../gui/plugin.toml", import.meta.url), "utf8");
  const version = /^version\s*=\s*"([^"]+)"/mu.exec(toml)?.[1];
  const entry = /^entry\s*=\s*"([^"]+)"/mu.exec(toml)?.[1];
  check("the GUI manifest version matches package.json", version === pkg.version);
  check("the GUI manifest entry is the desktop plugin", entry === "init.ts");
  check("package exports the GUI manifest", pkg.exports["./gui-experimental"] === "./gui/plugin.toml");
  const init = readFileSync(new URL("../gui/init.ts", import.meta.url), "utf8");
  check("the desktop plugin registers the /wayfinder command and map panel", init.includes('slash: { name: "wayfinder" }') && init.includes("ctx.AddPanel(") && init.includes('id: PANEL_ID'));
  check("the desktop plugin schedules refresh polling from the shared interval helper", init.includes("refreshPollMs()"));
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
