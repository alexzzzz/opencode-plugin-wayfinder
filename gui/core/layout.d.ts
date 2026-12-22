/**
 * Layered layout for a wayfinder graph.
 *
 * Layers run left to right by dependency order: a ticket sits right of every blocker, and
 * as late as its own dependents allow, so a fan of wires stays short. Rows inside a layer
 * are ordered by the barycenter of the neighbours that connect to them, so edges between
 * adjacent layers stay short.
 *
 * Pure data in, pure data out: no terminal, no renderer. The renderer decides how
 * much of the result fits.
 */
import { type Ticket } from "./model.ts";
export * from "./model.ts";
export interface Point {
    x: number;
    y: number;
}
/** The directions one routed wire uses in a cell. */
export interface CellTrace {
    h: boolean;
    v: boolean;
}
/**
 * The cells a path covers, with the directions the path uses in each one. This is the
 * router's own notion of occupancy: the layout claims cells through it and the wire
 * check reads the same trace, so a change here changes both sides at once.
 */
export declare function cellsOf(points: Point[]): Map<string, CellTrace>;
export interface LayoutNode {
    id: string;
    layer: number;
    order: number;
    /** Top-left corner of the node box. */
    x: number;
    y: number;
    w: number;
    h: number;
    /** Cell the incoming edge enters from the left. */
    inPort: Point;
    /** Cell the outgoing edge leaves to the right. */
    outPort: Point;
}
export interface LayoutEdge {
    from: string;
    to: string;
    /**
     * A jump crosses at least one whole column. In a box map its wire turns at the first
     * row that column leaves empty, runs along it past the boxes it has nothing to do with,
     * and turns back into the target, so it never pierces a box and stays as short as the
     * boxes allow.
     */
    jump?: boolean;
    points: Point[];
}
export interface LayoutOptions {
    nodeW: number;
    nodeH: number;
    rowGap: number;
    /**
     * The narrowest a gap may be, in cells: the travel a column wants before the next one.
     * A gap is never narrower than this and is otherwise as wide as its own wires need, so
     * two gaps of one map may differ.
     */
    minColGap: number;
    /** Rows one box needs, when it differs from `nodeH`; the rows below it move down. */
    heightOf?: (id: string) => number;
    /**
     * A bordered node is a frame with ports on its border. A node without a border — a
     * mark or a label — is text, so its ports sit in the free cells on either side of it.
     * Defaults to `nodeW > 1`.
     */
    bordered?: boolean;
}
export interface Layout {
    nodes: LayoutNode[];
    byId: Map<string, LayoutNode>;
    edges: LayoutEdge[];
    layers: LayoutNode[][];
    width: number;
    height: number;
    /** Dependencies omitted by the router because their blocker is not in an earlier column. */
    omittedDependencies: Array<{
        from: string;
        to: string;
    }>;
    warnings: string[];
}
/** One cell per ticket: what the map looks like when it is zoomed out. */
export declare const GLYPH_LAYOUT: LayoutOptions;
/**
 * The columns of a map, for a caller that has to size something before anything is drawn:
 * the rows a box map spends on its tallest column, and the warnings it shows.
 */
export declare function measureColumns(tickets: Ticket[]): {
    layers: string[][];
    warnings: string[];
};
export declare function layoutGraph(tickets: Ticket[], options: LayoutOptions): Layout;
