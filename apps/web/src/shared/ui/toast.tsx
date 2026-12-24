import { createStore, useStore } from '../lib/store.js';

const message = createStore<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

export function clearToast(): void {
  clearTimeout(timer);
  message.set(null);
}

export function toast(text: string): void {
  clearTimeout(timer);
  message.set(text);
  timer = setTimeout(clearToast, 4000);
}

export function Toasts() {
  const text = useStore(message);
  return (
    <div aria-live="polite" role="status" className="fixed right-6 bottom-6 z-40">
      {text && <p className="rounded-md bg-ink px-4 py-3 text-on-primary shadow-lg">{text}</p>}
    </div>
  );
}
