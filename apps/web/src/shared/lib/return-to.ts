// Where to go after sign in. Only our own signed-in pages are allowed, so a
// crafted link can't send someone to another site after they sign in.
const SAFE = /^\/(l\/[a-z0-9-]{1,40}|account)(\/[A-Za-z0-9_-]+)*$/;

export function safeReturnTo(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 300 && SAFE.test(value) ? value : undefined;
}
