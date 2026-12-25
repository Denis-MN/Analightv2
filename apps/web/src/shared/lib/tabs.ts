// Tabs of one browser share one session, so they share activity, lock and sign
// out. Nothing but the event name and a time is sent, and nothing is stored.
export type TabEvent =
  | { readonly kind: 'activity'; readonly at: number }
  | { readonly kind: 'locked' }
  | { readonly kind: 'unlocked' }
  | { readonly kind: 'signed_in' }
  | { readonly kind: 'signed_out' };

const channel =
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('labflow-session');

export function tellOtherTabs(event: TabEvent): void {
  channel?.postMessage(event);
}

export function onOtherTab(listener: (event: TabEvent) => void): () => void {
  const handle = (message: MessageEvent<TabEvent>): void => {
    listener(message.data);
  };
  channel?.addEventListener('message', handle);
  return () => channel?.removeEventListener('message', handle);
}
