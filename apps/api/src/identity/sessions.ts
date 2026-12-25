// Server-side sessions (P0-07, architecture/21 section 3, security/15).
// REQ-ACC-18, SEC-B-17, CTL-16 to CTL-21.
//
// The browser holds one opaque cookie. Each request looks it up once:
//   * Not found, expired, revoked or a disabled user: no session.
//   * The value from before the last rotation: accepted for 30 seconds, so
//     requests already in flight don't fail. After that it revokes the whole
//     session and the user is emailed (security/15 answer 1).
//   * Active but idle past the timeout: locked, not ended (S-06).
//   * More than 15 minutes since the last rotation: a new value is issued.
//   * Activity is recorded unless the request carries X-LabFlow-Background,
//     which only stops activity counting and never extends or skips anything (C8).
// The CSRF token for a signed-in browser is an HMAC of the session id, so
// rotation doesn't break open tabs and a token from another session fails.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../http/errors.js';
import { HEADERS, SESSION_COOKIE } from '@labflow/contracts';
import type { Database, IdentityStore } from '@labflow/db';
import type { Session } from '../http/guards.js';
import { readCookie } from '../http/cookies.js';
import { resetPage, type EmailQueue } from './email.js';
import { newToken, tokenDigest, type IdentityKeys } from './secrets.js';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const HOUR = 3600;

export const SESSION_SECONDS = 12 * HOUR;
export const SHARED_SESSION_SECONDS = 4 * HOUR;
export const MFA_PENDING_SECONDS = 5 * 60;
export const ROTATE_AFTER_SECONDS = 15 * 60;
export const REUSE_GRACE_SECONDS = 30;
export const DEFAULT_IDLE_SECONDS = 15 * 60;
/** Requests per minute per user, per API instance (doc 06 section 2). */
export const USER_REQUESTS_PER_MINUTE = 300;

declare module 'fastify' {
  interface FastifyRequest {
    /** undefined: not looked up yet. null: no session. */
    labflowSession?: Session | null;
  }
}

export interface SessionManagerOptions {
  readonly database: Database;
  readonly keys: IdentityKeys;
  readonly email: EmailQueue;
  /** Where the web app is, for the link in the warning email. */
  readonly webUrl: string;
  /** Until lab settings arrive (P0-08), every route uses this idle timeout. */
  readonly idleSeconds?: number;
  readonly userRequestsPerMinute?: number;
}

export interface SessionManager {
  /** The request's session, looked up once and cached on the request. */
  resolve(request: FastifyRequest, reply: FastifyReply): Promise<Session | null>;
  /** The CSRF token bound to a session. */
  csrfFor(sessionId: string): string;
  /** Starts a session inside the caller's identity transaction. Returns the cookie value. */
  start(
    store: IdentityStore,
    request: FastifyRequest,
    opts: { userId: string; mfaPending: boolean; sharedComputer: boolean },
  ): Promise<{ sessionId: string; token: string } | null>;
  /** Issues a new cookie value now (a privilege change). */
  rotate(store: IdentityStore, request: FastifyRequest): Promise<string | null>;
  setCookie(reply: FastifyReply, token: string, maxAgeSeconds: number | null): void;
  clearCookie(reply: FastifyReply): void;
}

export function lifetimeSeconds(sharedComputer: boolean): number {
  return sharedComputer ? SHARED_SESSION_SECONDS : SESSION_SECONDS;
}

export function userAgentOf(request: FastifyRequest): string | null {
  const ua = request.headers['user-agent'];
  return typeof ua === 'string' && ua.length > 0 ? ua.slice(0, 512) : null;
}

/** Fixed-window counter per user, in memory per instance. Shared counts come with staging (D-76). */
function userLimiter(perMinute: number): (userId: string) => boolean {
  let windowStart = Date.now();
  let counts = new Map<string, number>();
  return (userId) => {
    const now = Date.now();
    if (now - windowStart >= 60_000) {
      windowStart = now;
      counts = new Map();
    }
    const n = (counts.get(userId) ?? 0) + 1;
    counts.set(userId, n);
    return n <= perMinute;
  };
}

type Lookup =
  { kind: 'none' } | { kind: 'reuse' } | { kind: 'ok'; session: Session; newToken: string | null };

export function sessionManager(options: SessionManagerOptions): SessionManager {
  const idleSeconds = options.idleSeconds ?? DEFAULT_IDLE_SECONDS;
  const allow = userLimiter(options.userRequestsPerMinute ?? USER_REQUESTS_PER_MINUTE);

  const setCookie = (reply: FastifyReply, token: string, maxAge: number | null): void => {
    const age = maxAge === null ? '' : `; Max-Age=${String(Math.max(0, Math.floor(maxAge)))}`;
    reply.header(
      'set-cookie',
      `${SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax${age}`,
    );
  };
  const clearCookie = (reply: FastifyReply): void => {
    reply.header(
      'set-cookie',
      `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
    );
  };

  const cookieAge = (session: Session): number | null =>
    session.sharedComputer ? null : (session.expiresAt.getTime() - session.now.getTime()) / 1000;

  return {
    csrfFor(sessionId) {
      return Buffer.from(options.keys.mac('csrf', sessionId), 'hex').toString('base64url');
    },
    setCookie,
    clearCookie,

    async start(store, request, opts) {
      const token = newToken();
      const sessionId = await store.createSession({
        userId: opts.userId,
        tokenHash: tokenDigest(token),
        mfaPending: opts.mfaPending,
        sharedComputer: opts.sharedComputer,
        lifetimeSeconds: opts.mfaPending
          ? MFA_PENDING_SECONDS
          : lifetimeSeconds(opts.sharedComputer),
        userAgent: userAgentOf(request),
        ip: request.ip,
      });
      return sessionId ? { sessionId, token } : null;
    },

    async rotate(store, request) {
      const current = readCookie(request, SESSION_COOKIE);
      const session = request.labflowSession;
      if (!current || !TOKEN.test(current) || !session) return null;
      const next = newToken();
      const ok = await store.rotateSession(
        session.sessionId,
        tokenDigest(current),
        tokenDigest(next),
      );
      return ok ? next : null;
    },

    async resolve(request, reply) {
      if (request.labflowSession !== undefined) return request.labflowSession;
      request.labflowSession = null;
      const token = readCookie(request, SESSION_COOKIE);
      if (!token) return null;
      if (!TOKEN.test(token)) {
        clearCookie(reply);
        return null;
      }
      const hash = tokenDigest(token);
      const background = request.headers[HEADERS.background] === '1';

      const found = await options.database.withIdentity(
        request.id,
        async (store): Promise<Lookup> => {
          const s = await store.sessionByToken(hash);
          if (!s) return { kind: 'none' };
          const age = (from: Date): number => (s.now.getTime() - from.getTime()) / 1000;
          const base = {
            userId: s.userId,
            sessionId: s.sessionId,
            aal: s.aal,
            createdAt: s.createdAt,
            mfaVerifiedAt: s.mfaVerifiedAt,
            sharedComputer: s.sharedComputer,
            expiresAt: s.expiresAt,
            now: s.now,
          };

          if (s.matchedPrevious) {
            if (age(s.rotatedAt) > REUSE_GRACE_SECONDS) {
              await store.revokeSession(s.sessionId, 'token_reuse');
              await store.recordEvent({
                userId: s.userId,
                event: 'auth.session_reuse',
                sessionId: s.sessionId,
                ip: request.ip,
                userAgent: userAgentOf(request),
              });
              const profile = await store.userProfile(s.userId);
              if (profile) {
                await options.email.identity(store, {
                  kind: 'session_reuse',
                  to: profile.email,
                  resetLink: resetPage(options.webUrl),
                });
              }
              return { kind: 'reuse' };
            }
            return { kind: 'ok', session: { ...base, state: s.state }, newToken: null };
          }

          let state = s.state;
          if (state === 'active' && age(s.lastActivityAt) > idleSeconds) {
            await store.lockSession(s.sessionId);
            await store.recordEvent({
              userId: s.userId,
              event: 'auth.session_locked_idle',
              sessionId: s.sessionId,
              ip: request.ip,
              userAgent: userAgentOf(request),
            });
            state = 'locked';
          }
          let fresh: string | null = null;
          if (state !== 'mfa_pending' && age(s.rotatedAt) > ROTATE_AFTER_SECONDS) {
            const next = newToken();
            if (await store.rotateSession(s.sessionId, hash, tokenDigest(next))) fresh = next;
          }
          if (state === 'active' && !background) await store.touchSession(s.sessionId);
          return { kind: 'ok', session: { ...base, state }, newToken: fresh };
        },
      );

      if (found.kind === 'none') {
        clearCookie(reply);
        return null;
      }
      if (found.kind === 'reuse') {
        clearCookie(reply);
        return null;
      }
      if (!allow(found.session.userId))
        throw new AppError('RATE_LIMITED', undefined, { retryAfter: 60 });
      if (found.newToken) setCookie(reply, found.newToken, cookieAge(found.session));
      request.labflowSession = found.session;
      return found.session;
    },
  };
}
