export const SCREENSHOT_TIMEOUT_MS = 180_000;

/** Stop waiting even when a Chrome API does not support cancellation. */
export async function captureStep<T>(operation: () => Promise<T>, ms: number, message: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
        abort = () => reject(signal?.reason);
        signal?.addEventListener('abort', abort, { once: true });
      }),
      Promise.resolve().then(() => {
        signal?.throwIfAborted();
        return operation();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort', abort);
  }
}
