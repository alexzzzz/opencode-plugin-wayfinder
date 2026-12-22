/** Interval between automatic map refreshes, shared by the TUI and Desktop panels. */
export const REFRESH_MS = 30_000;

/**
 * How often Desktop checks its open panels for a due refresh. It samples a third of the
 * shared refresh interval, so a panel becomes due on the same REFRESH_MS clock as the TUI
 * and is picked up promptly without a second independent timer constant. At the default
 * 30-second interval this is the same 10-second poll the panel has always used.
 */
export function refreshPollMs(intervalMs: number = REFRESH_MS): number {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return 1;
  return Math.max(1, Math.floor(intervalMs / 3));
}
