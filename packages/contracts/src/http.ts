// HTTP conventions shared by the API and the web app (doc 06 section 2).

export const API_PREFIX = '/api/v1';

/** Header names, lower case as Node gives them. */
export const HEADERS = {
  requestId: 'x-request-id',
  idempotencyKey: 'idempotency-key',
  replayed: 'idempotent-replayed',
  csrf: 'x-csrf-token',
  /** Sent by the web app on polling, so polls never count as activity (architecture/21 C8). */
  background: 'x-labflow-background',
  retryAfter: 'retry-after',
} as const;

/** The session cookie: an opaque random value, its hash in identity.sessions (architecture/21). */
export const SESSION_COOKIE = '__Host-labflow-session';

/** The double-submit CSRF cookie (ADR-018). __Host- keeps it on this host only. */
export const CSRF_COOKIE = '__Host-labflow-csrf';

/** Same rule as withTenant() uses for the request id it stores. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** Clients send a random id per submit action and reuse it on retry. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * The only query parameter names a route may declare (REQ-NFR-14, SEC-B-06).
 * None of them can carry a name, phone number or token. Adding one is a
 * reviewed change. Free text search goes in a POST body, never the URL.
 */
export const SAFE_QUERY_KEYS = ['limit', 'cursor', 'sort', 'status', 'from', 'to'] as const;

/** Body and query keys refused on every route: the lab comes from the path only (CTL-01). */
export const TENANT_KEY_PATTERN = /^(tenant_?id|lab_?id)$/i;
