/**
 * Native OpenCode Desktop rendering for a wayfinder map.
 *
 * Cards and their text are real UI nodes (crisp text, wrapping, accessibility), pinned
 * over a transparent GPU canvas that draws the wires, arrowheads and selection ring and
 * owns pointer and wheel input. No terminal cells and no text painting.
 */

import ui from "@opencode/ui";
import { worldToView, type Camera, type Viewport } from "./core/camera.ts";
import {
  CARD_GAP,
  HEADER_H,
  META_SIZE,
  PAD_X,
  PAD_Y,
  TITLE_LINE_H,
  TITLE_SIZE,
  arrowHead,
  edgePath,
  glyphOf,
  type MapEdge,
  type MapLayout,
  type MapNode,
  type Point,
  type TicketState,
} from "./core/map-layout.ts";
import { shortId } from "./core/model.ts";
import { panelSizes, type MapState } from "./state.ts";

export const ROOT_KEY = "wayfinder:map-root";

/** Below this zoom a ticket is a compact mark chip instead of a full card. */
export const MARK_ZOOM = 0.72;

/** Keys the map claims while its root has focus. */
export const MAP_KEYS = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Tab",
  "shift+Tab",
  "Enter",
  "Escape",
  "r",
  "f",
  "+",
  "=",
  "-",
  "0",
  "q",
];

export interface PanelActions {
  refresh(): void;
  openMap(): void;
  zoom(factor: number): void;
  resetZoom(): void;
  fit(): void;
  openTicket(id: string): void;
  select(id: string | undefined): void;
  pointerDown(event: UiEvent): void;
  pointerMove(event: UiEvent): void;
  pointerUp(event: UiEvent): void;
  hover(entered: boolean): void;
  scroll(event: UiEvent): void;
  key(event: UiEvent): void;
}

export function stateColor(state: TicketState): SemanticToken {
  switch (state) {
    case "ready":
    case "done":
      return "status-success";
    case "claimed":
      return "status-info";
    case "blocked":
      return "status-warning";
    case "dropped":
      return "status-danger";
    case "map":
    default:
      return "accent";
  }
}

function isQuiet(state: TicketState): boolean {
  return state === "done" || state === "dropped";
}

function screenRect(node: MapNode, camera: Camera) {
  const topLeft = worldToView(camera, { x: node.x, y: node.y });
  return {
    x: topLeft.x,
    y: topLeft.y,
    w: node.w * camera.zoom,
    h: node.h * camera.zoom,
  };
}

function intersects(rect: { x: number; y: number; w: number; h: number }, viewport: Viewport, margin = 40): boolean {
  return (
    rect.x + rect.w >= -margin &&
    rect.y + rect.h >= -margin &&
    rect.x <= viewport.width + margin &&
    rect.y <= viewport.height + margin
  );
}

/** Screen rectangle of a compact mark chip, shared by rendering and hit-testing. */
export function markRect(node: MapNode, camera: Camera) {
  const tag = shortId(node.id);
  const w = Math.max(42, Math.round(20 + tag.length * 6.8));
  const h = 22;
  const rect = screenRect(node, camera);
  return {
    x: Math.round(rect.x + (rect.w - w) / 2),
    y: Math.round(rect.y + (rect.h - h) / 2),
    w,
    h,
  };
}

function renderHeader(view: View, state: MapState, sizes: ReturnType<typeof panelSizes>, actions: PanelActions): UiNode {
  const zoom = state.camera?.zoom ?? 1;
  const counts = state.layout?.counts;
  const title = state.graph?.title ?? "Wayfinder";
  let subtitle: string;
  if (!state.graph) {
    subtitle = state.loading ? "Loading map…" : state.error ? "Could not load the map" : "Wayfinder map";
  } else {
    const parts = [`${counts?.ready ?? 0} ready`, `${counts?.claimed ?? 0} claimed`, `${counts?.blocked ?? 0} blocked`];
    if (state.loading) parts.push("refreshing…");
    subtitle = sizes.narrow ? parts.slice(0, 2).join(" · ") : parts.join(" · ");
  }

  const controls: UiNode[] = [];
  if (!sizes.narrow) {
    if (state.graph?.url) {
      controls.push(
        ui.iconButton({
          key: "wayfinder-open-map",
          icon: "github",
          label: "Open map issue",
          help: "Open the map issue on GitHub",
          size: "small",
          onPress: view.Handler(() => actions.openMap()),
        }),
      );
    }
    controls.push(
      ui.iconButton({
        key: "wayfinder-zoom-out",
        icon: "minus",
        label: "Zoom out",
        help: "Zoom out (−)",
        size: "small",
        onPress: view.Handler(() => actions.zoom(1 / 1.25)),
      }),
      ui.button({
        key: "wayfinder-zoom-reset",
        text: `${Math.round(zoom * 100)}%`,
        size: "small",
        variant: "ghost",
        help: "Reset zoom to 100% (0)",
        onPress: view.Handler(() => actions.resetZoom()),
      }),
      ui.iconButton({
        key: "wayfinder-zoom-in",
        icon: "plus",
        label: "Zoom in",
        help: "Zoom in (+)",
        size: "small",
        onPress: view.Handler(() => actions.zoom(1.25)),
      }),
      ui.iconButton({
        key: "wayfinder-fit",
        icon: "expand",
        label: "Fit map",
        help: "Fit the whole map in view (F)",
        size: "small",
        onPress: view.Handler(() => actions.fit()),
      }),
    );
  }
  controls.push(
    ui.iconButton({
      key: "wayfinder-refresh",
      icon: "refresh",
      label: "Refresh map",
      help: state.loading ? "Refreshing…" : "Refresh the map now (R)",
      size: "small",
      disabled: state.loading,
      onPress: view.Handler(() => actions.refresh()),
    }),
  );

  return ui.row({ key: "wayfinder-header", h: sizes.header, w: "full", px: 14, gap: 8, align: "center", fill: "surface-1" }, [
    ui.col({ key: "wayfinder-titles", grow: 1, shrink: true, gap: 2 }, [
      ui.text(title, { size: 15, weight: "semibold", color: "text-strong", noWrap: true, truncate: true }),
      ui.text(subtitle, { size: 11, color: "text-weak", noWrap: true, truncate: true }),
    ]),
    ...controls,
  ]);
}

function renderBanner(state: MapState, sizes: ReturnType<typeof panelSizes>): UiNode {
  const lines = [...(state.error ? [`Refresh failed: ${state.error}`] : []), ...state.warnings];
  const bad = Boolean(state.error);
  const fill: SemanticToken = bad ? "status-danger-bg" : "status-warning-bg";
  const tone: SemanticToken = bad ? "status-danger" : "status-warning";
  return ui.row(
    { key: "wayfinder-banner", h: sizes.banner, w: "full", px: 14, gap: 8, align: "center", fill, help: lines.join("\n") },
    [
      ui.icon(bad ? "circle-exclamation" : "warning", { size: 14, color: tone }),
      ui.text(lines[0] ?? "", { size: 12, color: "text-base", noWrap: true, truncate: true, grow: 1 }),
      lines.length > 1 ? ui.badge({ text: `+${lines.length - 1}`, variant: bad ? "danger" : "warning" }) : null,
    ],
  );
}

function renderCard(node: MapNode, state: MapState, camera: Camera): UiNode {
  const rect = screenRect(node, camera);
  const zoom = camera.zoom;
  const selected = state.selected === node.id;
  const hovered = state.hovered === node.id;
  const quiet = isQuiet(node.state);
  const mark = stateColor(node.state);
  const border: SemanticToken = selected ? "accent" : quiet ? "border-weak" : mark;
  const fill: SemanticToken = selected ? "surface-2" : hovered ? "surface-hover" : "surface-1";
  const titleSize = Math.max(7, TITLE_SIZE * zoom);
  const lineHeight = Math.max(10, TITLE_LINE_H * zoom);
  const metaSize = Math.max(6.5, META_SIZE * zoom);
  return ui.col(
    {
      key: `wayfinder-card-${node.id}`,
      pin: { left: Math.round(rect.x), top: Math.round(rect.y) },
      w: Math.round(rect.w),
      h: Math.round(rect.h),
      fill,
      border,
      borderWidth: selected ? 2 : 1,
      radius: Math.max(4, Math.round(10 * zoom)),
      px: Math.max(4, PAD_X * zoom),
      py: Math.max(3, PAD_Y * zoom),
      gap: Math.max(1, CARD_GAP * zoom),
      opacity: quiet && !selected ? 0.86 : 1,
    },
    [
      ui.row({ key: "head", w: "full", h: Math.round(HEADER_H * zoom), align: "center", gap: Math.max(2, 5 * zoom) }, [
        ui.text(glyphOf(node.state), { color: mark, size: titleSize, weight: "bold", noWrap: true }),
        ui.text(shortId(node.id), {
          color: selected ? "accent" : "text-weak",
          size: metaSize + 1,
          weight: "semibold",
          noWrap: true,
        }),
        zoom >= 0.82 ? ui.text(node.ticket.type, { color: "text-weak", size: metaSize, noWrap: true, truncate: true }) : null,
        ui.spacer({ grow: 1 }),
        node.ticket.assignee && zoom >= 0.82
          ? ui.text(`@${node.ticket.assignee}`, {
              color: "text-weak",
              size: metaSize,
              noWrap: true,
              truncate: true,
              maxW: Math.max(30, 70 * zoom),
            })
          : null,
      ]),
      ui.text(node.ticket.title, {
        size: titleSize,
        lineHeight,
        weight: "medium",
        color: quiet ? "text-weak" : "text-strong",
        wrap: true,
      }),
    ],
  );
}

function renderMark(node: MapNode, state: MapState, camera: Camera): UiNode {
  const rect = markRect(node, camera);
  const selected = state.selected === node.id;
  const hovered = state.hovered === node.id;
  const quiet = isQuiet(node.state);
  const mark = stateColor(node.state);
  const border: SemanticToken = selected ? "accent" : quiet ? "border-weak" : mark;
  const fill: SemanticToken = selected ? "surface-selected" : hovered ? "surface-hover" : "surface-1";
  return ui.row(
    {
      key: `wayfinder-mark-${node.id}`,
      pin: { left: rect.x, top: rect.y },
      w: rect.w,
      h: rect.h,
      fill,
      border,
      borderWidth: selected ? 2 : 1,
      radius: 6,
      px: 6,
      gap: 4,
      align: "center",
      justify: "center",
      opacity: quiet ? 0.86 : 1,
    },
    [
      ui.text(glyphOf(node.state), { color: mark, size: 11, weight: "bold", noWrap: true }),
      ui.text(shortId(node.id), { color: quiet ? "text-weak" : "text-base", size: 11, weight: "semibold", noWrap: true }),
    ],
  );
}

function buildShapes(state: MapState, layout: MapLayout, camera: Camera): CanvasOp[] {
  const shapes: CanvasOp[] = [];
  const marks = camera.zoom < MARK_ZOOM;
  const toView = (point: Point): Point => worldToView(camera, point);
  const selected = state.selected;
  const hovered = state.hovered;

  for (const edge of layout.edges) {
    const hot = Boolean(selected) && (edge.from === selected || edge.to === selected);
    const warm = Boolean(hovered) && (edge.from === hovered || edge.to === hovered);
    const color: SemanticToken = hot ? "accent" : warm ? "text-weak" : "border-strong";
    const width = hot ? 2.2 : 1.4;
    shapes.push({
      kind: "path",
      d: edgePath(edge, toView, 10),
      stroke: color,
      strokeWidth: width,
    });
    shapes.push({
      kind: "polygon",
      points: arrowHead(edge, toView, hot ? 7.5 : 6.5),
      fill: color,
    });
  }

  const focus = selected ? layout.byId.get(selected) : undefined;
  if (focus) {
    if (marks) {
      const rect = markRect(focus, camera);
      shapes.push({
        kind: "rect",
        rect: [rect.x - 2, rect.y - 2, rect.w + 4, rect.h + 4],
        radius: 8,
        stroke: "accent",
        strokeWidth: 1.5,
      });
    } else {
      const rect = screenRect(focus, camera);
      const radius = Math.max(4, Math.round(10 * camera.zoom));
      shapes.push({
        kind: "rect",
        rect: [rect.x - 3, rect.y - 3, rect.w + 6, rect.h + 6],
        radius: radius + 3,
        stroke: "accent",
        strokeWidth: 1.5,
      });
    }
  }

  return shapes;
}

function renderEdgeLabel(view: View, edge: MapEdge, camera: Camera, hot: boolean): UiNode {
  const at = worldToView(camera, edge.labelAt);
  return ui.row(
    {
      key: `wayfinder-edge-${edge.key}`,
      pin: { left: Math.round(at.x), top: Math.round(at.y) },
      fill: "bg-base",
      radius: 4,
      px: 3,
      opacity: hot ? 1 : 0.9,
    },
    [ui.text(shortId(edge.to), { size: 10, weight: "semibold", color: hot ? "accent" : "text-weak", mono: true, noWrap: true })],
  );
}

function renderStage(view: View, state: MapState, sizes: ReturnType<typeof panelSizes>, actions: PanelActions): UiNode {
  const layout = state.layout!;
  const camera = state.camera!;
  const viewport = sizes.stage;
  const marks = camera.zoom < MARK_ZOOM;
  const children: UiNode[] = [];

  for (const node of layout.nodes) {
    const rect = marks ? markRect(node, camera) : screenRect(node, camera);
    if (!intersects(rect, viewport, 60)) continue;
    children.push(marks ? renderMark(node, state, camera) : renderCard(node, state, camera));
  }

  if (!marks) {
    for (const edge of layout.edges) {
      const hot = Boolean(state.selected) && (edge.from === state.selected || edge.to === state.selected);
      const warm = Boolean(state.hovered) && (edge.from === state.hovered || edge.to === state.hovered);
      if (!hot && !warm) continue;
      children.push(renderEdgeLabel(view, edge, camera, hot));
    }
  }

  if (!layout.nodes.length) {
    children.push(
      ui.col({ key: "wayfinder-empty", w: "full", h: viewport.height, align: "center", justify: "center", gap: 8 }, [
        ui.icon("fork", { size: 28, color: "text-weaker" }),
        ui.text("No tickets on this map yet", { size: 14, weight: "semibold", color: "text-strong" }),
        ui.text("Add sub-issues with a wayfinder:<type> label to see them here.", { size: 12, color: "text-weak" }),
      ]),
    );
  } else {
    const cursor = state.hovered ? "pointer" : "grab";
    children.push(
      ui.canvas(
        {
          key: "wayfinder-canvas",
          w: "full",
          h: "full",
          viewBox: [0, 0, viewport.width, viewport.height],
          crisp: true,
          cursor,
          onPointerDown: view.Handler(actions.pointerDown),
          onPointerMove: view.Handler(actions.pointerMove),
          onPointerUp: view.Handler(actions.pointerUp),
          onHover: view.Handler((event) => actions.hover(Boolean(event.entered))),
          onScroll: view.Handler(actions.scroll),
          shapes: buildShapes(state, layout, camera),
        },
      ),
    );
  }

  return ui.box({ key: "wayfinder-stage", w: "full", h: viewport.height, clip: true, fill: "bg-base" }, children);
}

function renderPending(view: View, state: MapState, sizes: ReturnType<typeof panelSizes>, actions: PanelActions): UiNode {
  if (state.loading) {
    return ui.col({ key: "wayfinder-loading", w: "full", h: sizes.stage.height, align: "center", justify: "center", gap: 10, fill: "bg-base" }, [
      ui.loader({}),
      ui.text("Loading the wayfinder map…", { size: 13, color: "text-weak" }),
    ]);
  }
  if (state.error) {
    return ui.col({ key: "wayfinder-error", w: "full", h: sizes.stage.height, align: "center", justify: "center", gap: 10, px: 28, fill: "bg-base" }, [
      ui.icon("outline-hexagonal-warning", { size: 30, color: "status-warning" }),
      ui.text("Could not load the wayfinder map", { size: 14, weight: "semibold", color: "text-strong" }),
      ui.text(state.error, { size: 12, color: "text-weak", textAlign: "center", wrap: true }),
      ui.text("Wayfinder reads a repository's map through the GitHub CLI (gh).", { size: 11, color: "text-weaker", textAlign: "center", wrap: true }),
      ui.button({ key: "wayfinder-retry", text: "Try again", icon: "refresh", size: "small", onPress: view.Handler(() => actions.refresh()) }),
    ]);
  }
  return ui.col({ key: "wayfinder-idle", w: "full", h: sizes.stage.height, align: "center", justify: "center", gap: 8, fill: "bg-base" }, [
    ui.loader({}),
    ui.text("Loading the wayfinder map…", { size: 13, color: "text-weak" }),
  ]);
}

function renderDetail(view: View, state: MapState, sizes: ReturnType<typeof panelSizes>, actions: PanelActions): UiNode {
  const layout = state.layout!;
  const node = state.selected ? layout.byId.get(state.selected) : undefined;
  if (!node) {
    return ui.row({ key: "wayfinder-detail", h: sizes.detail, w: "full", px: 14, align: "center", fill: "surface-1" }, [
      ui.text(
        sizes.compact
          ? "Click a ticket to select it. Drag to pan, scroll to zoom."
          : "Click a ticket to select it · drag to pan · scroll to zoom · arrows move · Enter opens · F fits",
        { size: 11, color: "text-weak", noWrap: true, truncate: true },
      ),
    ]);
  }
  const mark = stateColor(node.state);
  const quiet = isQuiet(node.state);
  const children: (UiNode | null)[] = [
    ui.text(glyphOf(node.state), { color: mark, size: 14, weight: "bold", noWrap: true }),
    ui.text(shortId(node.id), { size: 12, weight: "semibold", color: "text-strong", noWrap: true }),
  ];
  if (!sizes.narrow) {
    children.push(ui.text(node.ticket.type, { size: 11, color: "text-weak", noWrap: true }));
  }
  children.push(ui.text(node.ticket.title, { size: 12, color: quiet ? "text-weak" : "text-base", noWrap: true, truncate: true, grow: 1 }));
  if (!sizes.compact && node.ticket.assignee) {
    children.push(ui.text(`@${node.ticket.assignee}`, { size: 11, color: "text-weak", noWrap: true }));
  }
  if (node.ticket.url) {
    children.push(
      sizes.narrow
        ? ui.iconButton({
            key: "wayfinder-open-ticket",
            icon: "arrow-up-right",
            label: "Open issue",
            size: "small",
            onPress: view.Handler(() => actions.openTicket(node.id)),
          })
        : ui.button({
            key: "wayfinder-open-ticket",
            text: "Open issue",
            icon: "arrow-up-right",
            size: "small",
            variant: "neutral",
            onPress: view.Handler(() => actions.openTicket(node.id)),
          }),
    );
  }
  return ui.row({ key: "wayfinder-detail", h: sizes.detail, w: "full", px: 14, gap: 8, align: "center", fill: "surface-1" }, children);
}

const LEGEND: Array<{ state: TicketState; label: string }> = [
  { state: "ready", label: "ready" },
  { state: "claimed", label: "claimed" },
  { state: "blocked", label: "blocked" },
  { state: "done", label: "done" },
  { state: "dropped", label: "dropped" },
  { state: "map", label: "map" },
];

function renderLegend(state: MapState, sizes: ReturnType<typeof panelSizes>): UiNode {
  const items: UiNode[] = [];
  const shown = sizes.narrow ? LEGEND.slice(0, 5) : LEGEND;
  for (const entry of shown) {
    const quiet = isQuiet(entry.state);
    items.push(
      ui.row({ key: `wayfinder-key-${entry.state}`, gap: 4, align: "center" }, [
        ui.text(glyphOf(entry.state), { color: stateColor(entry.state), size: 12, weight: "bold", noWrap: true }),
        ui.text(entry.label, { size: 11, color: quiet ? "text-weak" : entry.state === "map" ? "accent" : "text-base", noWrap: true }),
      ]),
    );
  }
  return ui.row(
    { key: "wayfinder-legend", h: sizes.legend, w: "full", px: 14, gap: 14, align: "center", fill: "surface-1" },
    [
      ...items,
      ...(!sizes.compact
        ? [ui.spacer({ grow: 1 }), ui.text("Drag to pan · Scroll to zoom · Enter opens", { size: 11, color: "text-weaker", noWrap: true })]
        : []),
    ],
  );
}

/** Renders the whole panel for the current state and panel size. */
export function renderPanel(
  view: View,
  input: { state: MapState; width: number; height: number },
  actions: PanelActions,
): UiNode {
  const { state, width, height } = input;
  const sizes = panelSizes(width, height, state);
  const children: (UiNode | null | undefined | false)[] = [renderHeader(view, state, sizes, actions)];
  if (state.layout && state.graph && state.camera) {
    if (state.error || state.warnings.length) children.push(renderBanner(state, sizes));
    children.push(renderStage(view, state, sizes, actions));
    children.push(renderDetail(view, state, sizes, actions));
    children.push(renderLegend(state, sizes));
  } else {
    children.push(renderPending(view, state, sizes, actions));
  }
  return ui.frame(
    {
      key: ROOT_KEY,
      focusable: true,
      w: "full",
      h: "full",
      direction: "col",
      fill: "bg-base",
      color: "text-base",
      keys: MAP_KEYS,
      onKey: view.Handler(actions.key),
    },
    children,
  );
}
