/**
 * The name of the unique or check rule an error is about, or null. Drizzle wraps
 * the driver's error, so this looks at the causes too. Never the message: it can
 * hold values.
 */
export function brokenConstraint(error: unknown): string | null {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth++) {
    if (typeof e !== 'object') return null;
    if ('code' in e && (e.code === '23505' || e.code === '23514')) {
      return 'constraint' in e && typeof e.constraint === 'string' ? e.constraint : null;
    }
    e = 'cause' in e ? e.cause : undefined;
  }
  return null;
}
