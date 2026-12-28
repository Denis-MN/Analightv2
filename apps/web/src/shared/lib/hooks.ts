import { PRODUCT_NAME } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { locked, meQuery } from './session.js';
import { useStore } from './store.js';

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · ${PRODUCT_NAME}`;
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

/**
 * True while a shared computer is locked. A page then takes loaded patient data
 * off the screen and out of memory, and loads it again after (SEC-C-51). Only
 * what the person was typing may stay. Never use useKept() for patient data.
 */
export function useCleared(): boolean {
  const isLocked = useStore(locked);
  const me = useQuery({ ...meQuery, enabled: false }).data;
  return isLocked && me?.session.sharedComputer === true;
}

/** The value once it has stopped changing. */
export function useSettled<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [value, ms]);
  return settled;
}

function screenIs(width: string) {
  const fits = (): boolean => typeof matchMedia !== 'function' || matchMedia(width).matches;
  const watch = (changed: () => void) => {
    if (typeof matchMedia !== 'function') return () => undefined;
    const query = matchMedia(width);
    query.addEventListener('change', changed);
    return () => {
      query.removeEventListener('change', changed);
    };
  };
  return (): boolean => useSyncExternalStore(watch, fits);
}
/** Phones only look at a lab, they don't change it (D-36). The API doesn't depend on this. */
export const useWide = screenIs('(min-width: 768px)');
/** Room for a list and a form next to each other. */
export const useRoomy = screenIs('(min-width: 1440px)');

export function waitLabel(seconds: number): string {
  if (seconds > 90) return `Try again in ${String(Math.ceil(seconds / 60))} minutes`;
  return `Try again in ${String(seconds)} ${seconds === 1 ? 'second' : 'seconds'}`;
}
