import { useEffect, useState, useSyncExternalStore } from 'react';

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · LabFlow`;
  }, [title]);
}

/** Seconds left to wait, counting down. From Retry-After, so the server decides. */
export function useWait(): readonly [secondsLeft: number, wait: (seconds: number) => void] {
  const [until, setUntil] = useState(0);
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (until === 0) return undefined;
    const timer = setInterval(() => {
      const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setLeft(seconds);
      if (seconds === 0) setUntil(0);
    }, 250);
    return () => {
      clearInterval(timer);
    };
  }, [until]);
  return [
    left,
    (seconds) => {
      setLeft(Math.ceil(seconds));
      setUntil(Date.now() + seconds * 1000);
    },
  ];
}

/**
 * The last loaded value, kept while the query is empty. Locking a shared
 * computer empties the cache (SEC-C-42), and a page with a half typed form
 * must stay as it is until the data is back.
 */
export function useKept<T>(value: T | undefined): T | undefined {
  const [kept, setKept] = useState(value);
  if (value !== undefined && value !== kept) setKept(value);
  return value ?? kept;
}

const WIDE = '(min-width: 768px)';
const wide = (): boolean => typeof matchMedia !== 'function' || matchMedia(WIDE).matches;

/** Phones only look at a lab, they don't change it (D-36). The API doesn't depend on this. */
export function useWide(): boolean {
  return useSyncExternalStore((changed) => {
    if (typeof matchMedia !== 'function') return () => undefined;
    const query = matchMedia(WIDE);
    query.addEventListener('change', changed);
    return () => {
      query.removeEventListener('change', changed);
    };
  }, wide);
}

export function waitLabel(seconds: number): string {
  if (seconds > 90) return `Try again in ${String(Math.ceil(seconds / 60))} minutes`;
  return `Try again in ${String(seconds)} ${seconds === 1 ? 'second' : 'seconds'}`;
}
