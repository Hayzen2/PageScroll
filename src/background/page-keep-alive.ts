/** The page restores itself if the extension stops talking to it (see the
 * watchdog in pageCommand). In a background tab, Chrome can stall a single
 * screenshot for close to that long, so the worker proves it is still alive
 * on its own schedule instead of relying on the next capture step.
 */
export const PAGE_KEEP_ALIVE_MS = 5000;

export interface IntervalTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

/** Ping the page every `intervalMs` until the returned stop function runs.
 * Pings never overlap, and a failed ping is ignored: the capture step that
 * follows reports any real loss of the page.
 */
export function startPageKeepAlive(
  ping: () => Promise<unknown>,
  intervalMs = PAGE_KEEP_ALIVE_MS,
  timers: IntervalTimers = globalThis,
): () => void {
  let pending = false,
    stopped = false;
  const id = timers.setInterval(() => {
    if (pending || stopped) return;
    pending = true;
    ping()
      .catch(() => {})
      .finally(() => {
        pending = false;
      });
  }, intervalMs);
  return () => {
    if (stopped) return;
    stopped = true;
    timers.clearInterval(id);
  };
}
