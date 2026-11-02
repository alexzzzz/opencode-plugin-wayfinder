/**
 * The map's colour language: what a cell means decides its colour, never where it
 * sits. Colour says one thing — the state of a ticket — and everything else steps
 * back so the graph reads at a glance.
 *
 * Kept apart from the TUI so the mapping can be checked without a terminal, and
 * narrow on purpose: it reads the tokens it needs and nothing else.
 */

import type { RGBA } from "@opentui/core";
import type { Role } from "./render.ts";

type Scale = Readonly<Partial<Record<number, RGBA>>>;

/** The theme tokens the palette reads; a host theme carries more than this. */
export interface ThemeColors {
  readonly text: {
    readonly base: RGBA;
    readonly muted: RGBA;
    readonly faint: RGBA;
    readonly feedback: Readonly<Record<"error" | "warning" | "success" | "info", { readonly base: RGBA }>>;
  };
  readonly hue: Readonly<Record<"accent", Scale>>;
}

/**
 * A hue scale at the step the map uses. 400 is the readable middle of a dark or a
 * light scale; a theme that defines only part of the ramp falls to its neighbours.
 */
function shade(scale: Scale, fallback: RGBA): RGBA {
  return scale[400] ?? scale[500] ?? scale[600] ?? scale[300] ?? fallback;
}

/**
 * One colour per role. The states that ask for something are loud, a closed ticket is
 * quiet, and its mark keeps the one colour that says how it ended.
 */
export function palette(theme: ThemeColors): Record<Role, RGBA> {
  const accent = shade(theme.hue.accent, theme.text.base);
  return {
    chrome: theme.text.muted,
    text: theme.text.base,
    edge: theme.text.faint,
    warning: theme.text.feedback.warning.base,
    ready: theme.text.feedback.success.base,
    claimed: theme.text.feedback.info.base,
    // Blocked is the one state the map asks you to move, so it takes the theme's
    // yellow; the states that need no hand stay quieter or step back.
    blocked: theme.text.feedback.warning.base,
    // A closed ticket's frame is as quiet as the wires: it is history, not work.
    settled: theme.text.faint,
    done: theme.text.feedback.success.base,
    dropped: theme.text.feedback.error.base,
    // The selected ticket's own edges burn in its colour, so the wiring of one ticket
    // can be followed through a map that draws every edge.
    focus: theme.hue.accent[300] ?? accent,
    map: accent,
    selected: theme.hue.accent[300] ?? accent,
  };
}
