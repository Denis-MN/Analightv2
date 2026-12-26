// Where to go after sign in. Only our own signed-in pages are allowed, so a
// crafted link can't send someone to another site after they sign in.
// The invite page is there for people who sign in to accept (P-08), and the new
// address page for people who sign in to confirm it (A-01).
const SAFE = /^\/(invite|confirm-email-change|(l\/[a-z0-9-]{1,40}|account)(\/[A-Za-z0-9_-]+)*)$/;

export function safeReturnTo(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 300 && SAFE.test(value) ? value : undefined;
}
