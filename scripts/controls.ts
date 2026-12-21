/**
 * The dropped characters the issue-text fixtures put into titles and assignees: an ESC,
 * a bell, a newline, a tab, DEL, a C1 control, a bidi override, an isolate start and a
 * pop isolate. Checks look for these concrete characters and compare against literal
 * cleaned strings, so they fail on a leak without copying the cleaning rule.
 */
export const DROPPED_FIXTURE_CHARACTERS = [
  "\u001b",
  "\u0007",
  "\n",
  "\t",
  "\u007f",
  "\u0085",
  "\u202e",
  "\u2066",
  "\u2069",
] as const;

/** The dropped fixture characters that still appear in `value`. */
export function leakedControls(value: string): string[] {
  return DROPPED_FIXTURE_CHARACTERS.filter((char) => value.includes(char));
}
