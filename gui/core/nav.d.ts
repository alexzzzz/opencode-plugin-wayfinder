/**
 * Arrow-key navigation over the drawn map: a press moves the selection to the block a
 * reader would point at with their finger, not to the next id in a list. The geometry is
 * the one on screen, so a zoom or a pan changes the answer the same way it changes what
 * the eye sees.
 *
 * The rules are the ones a person follows without thinking:
 * - the target has to lie in the pressed direction, judged by the block's centre;
 * - a block in the same row (or column) wins over a diagonal one, even if the diagonal
 *   one starts closer, because the eye reads the row as the line to follow;
 * - among equals, the nearest along the axis wins;
 * - nothing lies that way: the selection stays, because a wrap to the far side of the
 *   map reads as a jump into nowhere.
 */
/** A ticket's rectangle on the map. The TUI passes screen cells, the GUI world points. */
export interface Target {
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}
export type Direction = "up" | "down" | "left" | "right";
/** The block a press should land on, or nothing when the pressed side is empty. */
export declare function step(targets: readonly Target[], from: string, direction: Direction): string | undefined;
