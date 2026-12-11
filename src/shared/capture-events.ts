/** Cross-view notification only; screenshot data stays in IndexedDB. */
const channelName = 'pagescroll-capture-events';
function publish(message: 'saved' | { redactions: string }): void {
  try {
    const channel = new BroadcastChannel(channelName);
    try {
      channel.postMessage(message);
    } finally {
      channel.close();
    }
  } catch {
    /* The library can refresh and exports check storage directly. */
  }
}
export const notifyCaptureSaved = () => publish('saved');
export const notifyRedactionsChanged = (id: string) => publish({ redactions: id });

export function subscribeRedactionsChanged(id: string, refresh: () => void): () => void {
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = event => {
    if (event.data?.redactions === id) refresh();
  };
  return () => channel.close();
}
export function subscribeCaptureSaved(refresh: () => void): () => void {
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = event => {
    if (event.data === 'saved') refresh();
  };
  return () => channel.close();
}
