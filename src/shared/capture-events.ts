/** Cross-view notification only; screenshot data stays in IndexedDB. */
const channelName = 'pagescroll-capture-events';
export function notifyCaptureSaved(): void {
  try {
    const channel = new BroadcastChannel(channelName);
    try {
      channel.postMessage('saved');
    } finally {
      channel.close();
    }
  } catch {
    /* Library also refreshes when focused. */
  }
}
export function subscribeCaptureSaved(refresh: () => void): () => void {
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = event => {
    if (event.data === 'saved') refresh();
  };
  return () => channel.close();
}
