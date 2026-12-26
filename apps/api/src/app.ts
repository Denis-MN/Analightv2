// The Fastify app (P0-06, ADR-014, doc 06). buildApp() wires the security
// hooks, error handling, logging and the route table. main.ts starts it.
// Tests call buildApp() with fakes for the session and membership answers.
import rateLimit from '@fastify/rate-limit';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { API_PREFIX } from '@labflow/contracts';
import type { Database } from '@labflow/db';
import type { FileStorage } from './files/storage.js';
import { AppError, installErrorHandlers } from './http/errors.js';
import type { Authenticator, MembershipSource } from './http/guards.js';
import { readiness } from './http/ready.js';
import { loggerOptions } from './http/logging.js';
import { addRoute, ROUTE_MARK } from './http/routes.js';
import { installSecurity, requestId } from './http/security.js';
import type { Pictures } from './pictures/client.js';
import type { IdentityDeps } from './routes/auth.js';
import { registerRoutes } from './routes/index.js';
import { createMembershipSource } from './tenancy/memberships.js';

export interface AppOptions {
  readonly database: Database;
  /** Login service, keys, captcha, email and the session manager (P0-07). */
  readonly identity: IdentityDeps;
  /** Private object storage (P0-09). */
  readonly storage: FileStorage;
  /** Cleans pictures in a service of its own (SEC-C-62). */
  readonly pictures: Pictures;
  /** Who is calling. Default: the session cookie. Unit tests pass a fake. */
  readonly authenticator?: Authenticator;
  /** Who may use which lab. Default: memberships in the database (P0-08). Unit tests pass a fake. */
  readonly memberships?: MembershipSource;
  readonly webOrigins: readonly string[];
  /** Addresses whose X-Forwarded-For we believe. Default: nobody's (config.ts). */
  readonly trustedProxies?: readonly string[];
  /** pino level, or 'silent'. */
  readonly logLevel: string;
  /** Requests per minute from one client address. Default RATE_LIMIT_PER_MINUTE. */
  readonly rateLimitPerMinute?: number;
  /** Where log lines go. Default stdout. Tests read them from here. */
  readonly logStream?: { write(line: string): void };
}

export const BODY_LIMIT = 1_048_576;

/**
 * A ceiling per client address, high because many staff can share one office
 * IP (SEC-B-08). Signed-in users also have a per-user limit (identity/sessions.ts).
 * Behind a web server or load balancer, trustedProxies must name it, or every
 * client shares one address (P0-13).
 */
export const RATE_LIMIT_PER_MINUTE = 600;

export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({
    // Whose X-Forwarded-For we believe. Nobody's unless named (security/14).
    trustProxy: options.trustedProxies?.length ? [...options.trustedProxies] : false,
    logger: loggerOptions(options.logLevel, options.logStream),
    genReqId: requestId,
    requestIdHeader: false,
    // Fastify's own request logs carry raw URLs. We log route templates instead.
    logController: new LogController({
      requestIdLogLabel: 'requestId',
      disableRequestLogging: true,
    }),
    exposeHeadRoutes: false,
    bodyLimit: BODY_LIMIT,
    onProtoPoisoning: 'error',
    onConstructorPoisoning: 'error',
    return503OnClosing: true,
    routerOptions: { caseSensitive: true, ignoreTrailingSlash: false, maxParamLength: 64 },
  });

  // Default deny (CTL-11): a route that didn't come through addRoute() has
  // no declared access rule, so the app refuses to start with it.
  app.addHook('onRoute', (route) => {
    if (!route.config?.[ROUTE_MARK]) {
      throw new Error(`Route ${String(route.method)} ${route.url} has no contract. Use addRoute()`);
    }
  });

  // JSON bodies only.
  app.removeContentTypeParser(['text/plain']);

  const sessions = options.identity.sessions;
  const authenticator: Authenticator = options.authenticator ?? {
    authenticate: (request, reply) => sessions.resolve(request, reply),
    lockIdle: (request, session) => sessions.lockIdle(request, session),
  };
  installSecurity(app, options.webOrigins, async (request, reply) => {
    const session = await sessions.resolve(request, reply);
    return session ? sessions.csrfFor(session.sessionId) : null;
  });
  installErrorHandlers(app);

  app.addHook('onResponse', async (request, reply) => {
    // The platform asks every few seconds. Only a "no" is worth a line.
    const quiet = request.routeOptions.url === `${API_PREFIX}/ready` && reply.statusCode === 200;
    request.log[quiet ? 'debug' : 'info'](
      {
        route: request.routeOptions.url ?? 'unmatched',
        method: request.method,
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
        ...(request.labflowTenantId ? { tenantId: request.labflowTenantId } : {}),
        ...(request.labflowUserId ? { userId: request.labflowUserId } : {}),
      },
      'request.completed',
    );
  });

  // Loaded before the routes, so it covers every one of them.
  void app.register(rateLimit, {
    global: true,
    hook: 'onRequest',
    max: options.rateLimitPerMinute ?? RATE_LIMIT_PER_MINUTE,
    timeWindow: 60_000,
    keyGenerator: (request) => request.ip,
    errorResponseBuilder: () => new AppError('RATE_LIMITED'),
  });
  void app.register((scope, _opts, done) => {
    registerRoutes(
      scope,
      {
        database: options.database,
        authenticator,
        memberships: options.memberships ?? createMembershipSource(options.database),
      },
      options.identity,
      options.storage,
      options.pictures,
      readiness([() => options.database.verifyLogin(), () => options.storage.reachable()]),
    );
    done();
  });
  return app;
}

export { addRoute };
