// Request id, CORS, CSRF and security headers (REQ-NFR-07, SEC-B-10, ADR-018,
// CTL-21, CTL-81, doc 07 section 11).
//
// * CORS: exact origins from WEB_ORIGINS, credentials allowed for those only.
//   Any other origin gets no CORS headers, and its preflight is refused.
// * CSRF: every POST, PUT, PATCH and DELETE needs X-CSRF-Token equal to the
//   __Host- cookie set by GET /api/v1/csrf (double submit). A mutation that
//   carries an Origin header must come from an allowed origin as well.
// * Headers: the API serves JSON only, so its CSP allows nothing at all.
//   The web app's own CSP is set where it is served (P0-12).
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CSRF_COOKIE, HEADERS, REQUEST_ID_PATTERN } from '@labflow/contracts';
import { sendProblem } from './errors.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CSRF_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'strict-transport-security': 'max-age=63072000; includeSubDomains; preload',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-site',
  'cache-control': 'no-store',
};

const ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE';
const ALLOW_HEADERS = [
  'content-type',
  HEADERS.csrf,
  HEADERS.idempotencyKey,
  HEADERS.requestId,
  'if-match',
].join(', ');
const EXPOSE_HEADERS = [HEADERS.requestId, HEADERS.replayed].join(', ');

/** Keeps a well formed X-Request-Id from the caller, or makes a new one. */
export function requestId(req: IncomingMessage): string {
  const given = req.headers[HEADERS.requestId];
  return typeof given === 'string' && REQUEST_ID_PATTERN.test(given) ? given : randomUUID();
}

/** One cookie's value from the Cookie header. */
export function readCookie(request: FastifyRequest, name: string): string | undefined {
  const header = request.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** The browser's CSRF token, reused if it already has a valid one. */
export function issueCsrfToken(request: FastifyRequest, reply: FastifyReply): string {
  const existing = readCookie(request, CSRF_COOKIE);
  const token =
    existing && CSRF_TOKEN.test(existing) ? existing : randomBytes(32).toString('base64url');
  reply.header('set-cookie', `${CSRF_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict`);
  return token;
}

function csrfMatches(request: FastifyRequest): boolean {
  const header = request.headers[HEADERS.csrf];
  const cookie = readCookie(request, CSRF_COOKIE);
  if (typeof header !== 'string' || !cookie) return false;
  if (!CSRF_TOKEN.test(header) || !CSRF_TOKEN.test(cookie)) return false;
  return timingSafeEqual(Buffer.from(header), Buffer.from(cookie));
}

export function installSecurity(app: FastifyInstance, webOrigins: readonly string[]): void {
  // Header values come from our own list, never copied from the request.
  const allowed = new Map(webOrigins.map((o) => [o, o]));

  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    const match = typeof origin === 'string' ? allowed.get(origin) : undefined;
    const known = match !== undefined;
    reply.header('vary', 'Origin');
    if (known) {
      reply.header('access-control-allow-origin', match);
      reply.header('access-control-allow-credentials', 'true');
      reply.header('access-control-expose-headers', EXPOSE_HEADERS);
    }

    // Preflight. Answered here for every path, so no OPTIONS routes exist.
    if (request.method === 'OPTIONS') {
      if (!known || !request.headers['access-control-request-method']) {
        return sendProblem(request, reply, 'ORIGIN_NOT_ALLOWED');
      }
      return reply
        .code(204)
        .header('access-control-allow-methods', ALLOW_METHODS)
        .header('access-control-allow-headers', ALLOW_HEADERS)
        .header('access-control-max-age', '600')
        .send();
    }

    if (MUTATING.has(request.method)) {
      if (origin !== undefined && !known) return sendProblem(request, reply, 'ORIGIN_NOT_ALLOWED');
      if (!csrfMatches(request)) return sendProblem(request, reply, 'CSRF_FAILED');
    }
    return undefined;
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.headers(SECURITY_HEADERS);
    reply.header(HEADERS.requestId, request.id);
    return payload;
  });
}
