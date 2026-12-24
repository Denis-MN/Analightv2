// Idle rule (S-06, REQ-ACC-18). The API locks an idle session after 15
// minutes. This mirrors it on screen: a warning 2 minutes before, then a lock.
// It works from the clock, so a laptop that slept locks as soon as it wakes.
export const IDLE_LIMIT_MS = 15 * 60_000;
export const IDLE_WARNING_MS = 2 * 60_000;
/** While someone is busy on screen without calling the API, tell it this often. */
export const KEEP_ALIVE_MS = 4 * 60_000;

export type IdlePhase =
  | { readonly kind: 'active' }
  | { readonly kind: 'warning'; readonly secondsLeft: number }
  | { readonly kind: 'expired' };

export function idlePhase(lastActivity: number, now: number): IdlePhase {
  const left = IDLE_LIMIT_MS - (now - lastActivity);
  if (left <= 0) return { kind: 'expired' };
  if (left <= IDLE_WARNING_MS) return { kind: 'warning', secondsLeft: Math.ceil(left / 1000) };
  return { kind: 'active' };
}

export function clock(seconds: number): string {
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}
