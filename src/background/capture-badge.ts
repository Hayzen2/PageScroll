export const COMPLETION_BADGE_MS = 10_000;

type BadgeAction = Pick<typeof chrome.action, 'setBadgeText'>;

/** Owns the global toolbar badge. New jobs invalidate old completion timers. */
export function createCaptureBadge(action: BadgeAction) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;

  async function set(text: string): Promise<void> {
    const current = ++revision;
    if (timeout !== undefined) {
      clearTimeout(timeout);
      timeout = undefined;
    }
    try {
      await action.setBadgeText({ text });
    } catch {
      // The toolbar may be unavailable during browser shutdown.
      return;
    }
    if (text === '✓' && current === revision) {
      timeout = setTimeout(() => {
        if (current === revision) void set('');
      }, COMPLETION_BADGE_MS);
    }
  }

  return { set };
}
