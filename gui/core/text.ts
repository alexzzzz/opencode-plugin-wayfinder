/** Text sanitising shared by the TUI width helper and the GitHub parser. */

/** Terminal control characters that must never reach cells, rows or the host:
 *  C0 controls, DEL, C1 controls and bidi embedding/override/isolate controls. */
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** Drops terminal control characters from external text; normal Unicode is untouched. */
export function cleanText(value: string): string {
  return value.replace(CONTROL, "");
}
