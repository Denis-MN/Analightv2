// The route runner (P0-06). Every route goes through addRoute(), and the app
// refuses any route registered another way (app.ts). In order, for each request:
//   1. Access. Public routes skip this. Others need an active session (401;
//      SESSION_LOCKED when locked), unless the contract also allows a locked
//      or MFA-pending one. Lab routes also need an active membership in the
//      lab named in the path (404 if not, so a lab's existence isn't
//      confirmed), a lab status that allows the method (404 or 403), the
//      route's permission (403), and for step-up routes an MFA code from the
//      last 15 minutes (401 MFA_REQUIRED), all before the handler runs.
//   2. No tenant or lab field anywhere in the query or body (400, CTL-01).
//   3. Params, query and body parsed by the contract (404 for a bad id,
//      400 with field errors otherwise). Unknown fields are refused.
//   4. The handler. Lab routes run inside one withTenant() transaction, with
//      the lab from the path, the user from the session and the request id.
//   5. The response parsed by the contract, so unlisted fields never leave.
//   6. If an Auditor read something, or anyone looked at a patient's record, a
//      read.* event in the same transaction (REQ-ACC-23, SEC-B-15, doc 04 §4.6).
// Idempotent routes store the response in the same transaction (REQ-ORD-05).
// The stored hash covers the method, path template, lab, parsed path params,
// parsed query and body, so a key reused on another record is refused (SEC-C-25).
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  API_PREFIX,
  HEADERS,
  IDEMPOTENCY_KEY_PATTERN,
  TENANT_KEY_PATTERN,
  paramsSchema,
  type BodyOf,
  type FieldError,
  type ParamsOf,
  type QueryOf,
  type ResponseOf,
  type RouteContract,
} from '@labflow/contracts';
import {
  findStoredResponse,
  isDuplicateKey,
  recordRead,
  saveStoredResponse,
  type Database,
  type TenantContext,
  type TenantDb,
} from '@labflow/db';
import { AppError } from './errors.js';
import {
  isMfaFresh,
  labAccess,
  type Authenticator,
  type Membership,
  type MembershipSource,
  type Session,
} from './guards.js';

export interface RouteDeps {
  readonly database: Database;
  readonly authenticator: Authenticator;
  readonly memberships: MembershipSource;
}

export interface LabContext {
  readonly labId: string;
  readonly membershipId: string;
  readonly roles: Membership['roles'];
  readonly permissions: Membership['permissions'];
}

interface BaseInput<C extends RouteContract> {
  readonly params: ParamsOf<C>;
  readonly query: QueryOf<C>;
  readonly body: BodyOf<C>;
  readonly request: FastifyRequest;
  readonly reply: FastifyReply;
}

type AccessInput<C extends RouteContract> = C['access'] extends { kind: 'lab' }
  ? { readonly session: Session; readonly lab: LabContext; readonly db: TenantDb }
  : C['access'] extends { kind: 'user' }
    ? { readonly session: Session }
    : object;

export type HandlerInput<C extends RouteContract> = BaseInput<C> & AccessInput<C>;
export type RouteHandler<C extends RouteContract> = (
  input: HandlerInput<C>,
) => Promise<ResponseOf<C>>;

/** Marks routes registered through addRoute(). app.ts refuses any other. */
export const ROUTE_MARK = 'labflowContract';

declare module 'fastify' {
  interface FastifyContextConfig {
    labflowContract?: RouteContract;
  }
  interface FastifyRequest {
    labflowUserId?: string;
    labflowTenantId?: string;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DEPTH = 32;
const NO_QUERY = z.strictObject({});

/** True if any key at any depth names a tenant or lab. */
export function hasTenantKey(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH || typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value)) return value.some((v) => hasTenantKey(v, depth + 1));
  return Object.entries(value).some(
    ([k, v]) => TENANT_KEY_PATTERN.test(k) || hasTenantKey(v, depth + 1),
  );
}

/**
 * Field errors with fixed text. Only the path comes from the issue, and keys
 * the caller invented are never echoed back.
 */
export function fieldErrors(where: string, error: z.ZodError): FieldError[] {
  return error.issues.slice(0, 50).map((issue) => ({
    pointer: [where, ...issue.path.map((p) => String(p).replace(/~/g, '~0').replace(/\//g, '~1'))]
      .map((p) => `/${p}`)
      .join(''),
    code: issue.code,
    message: issue.code === 'unrecognized_keys' ? 'Unknown field.' : 'Invalid value.',
  }));
}

function parse<S extends z.ZodType>(schema: S, value: unknown, where: string): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError('VALIDATION_FAILED', fieldErrors(where, result.error));
  return result.data;
}

/** Stable JSON: object keys sorted at every level. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return value === undefined ? 'null' : JSON.stringify(value);
}

const snake = (id: string): string => id.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * What a recorded read is called in the audit log: the route, and the record
 * it named, or the lab. Never what was in the answer.
 */
export function readEvent(contract: RouteContract, params: Readonly<Record<string, string>>) {
  const name = Object.keys(params)
    .filter((p) => p !== 'labId')
    .at(-1);
  return {
    action: `read.${snake(contract.id)}`,
    entityType: name ? snake(name.replace(/Id$/, '')) : 'lab',
    entityId: params[name ?? 'labId'] ?? '',
  } as const;
}

interface Outcome {
  readonly status: number;
  readonly body: unknown;
  readonly replayed: boolean;
}

export function addRoute<const C extends RouteContract>(
  app: FastifyInstance,
  deps: RouteDeps,
  contract: C,
  handler: RouteHandler<C>,
): void {
  const params = paramsSchema(contract.path);
  const status = contract.status ?? 200;
  const reads = contract.method === 'GET' || contract.reads === true;

  async function authorise(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{
    session?: Session;
    lab?: LabContext;
  }> {
    if (contract.access.kind === 'public') return {};
    const session = await deps.authenticator.authenticate(request, reply);
    if (!session || !UUID.test(session.userId)) throw new AppError('UNAUTHENTICATED');
    if (session.state !== 'active' && !(contract.allowStates ?? []).includes(session.state)) {
      throw new AppError(session.state === 'locked' ? 'SESSION_LOCKED' : 'UNAUTHENTICATED');
    }
    request.labflowUserId = session.userId;
    if (contract.access.kind === 'user') return { session };

    const labId = (request.params as Record<string, unknown>)['labId'];
    if (typeof labId !== 'string' || !UUID.test(labId)) throw new AppError('LAB_NOT_FOUND');
    const membership = await deps.memberships.find({
      userId: session.userId,
      labId,
      requestId: request.id,
    });
    if (!membership) throw new AppError('LAB_NOT_FOUND');
    const access = labAccess(membership.tenantStatus, reads ? 'GET' : request.method);
    if (access === 'hidden') throw new AppError('LAB_NOT_FOUND');
    request.labflowTenantId = labId;
    // The session may carry a longer limit, from a lab it opened before (SEC-C-65).
    const idleMs = session.now.getTime() - session.lastActivityAt.getTime();
    if (session.state === 'active' && idleMs > membership.labIdleMinutes * 60_000) {
      await deps.authenticator.lockIdle(request, session);
      throw new AppError('SESSION_LOCKED');
    }
    // Signed out of this lab by an admin: other labs and the session go on (SEC-B-12).
    if (membership.labSignoutAt && session.createdAt <= membership.labSignoutAt) {
      throw new AppError('LAB_SESSION_ENDED');
    }
    // A Lab Admin or Auditor of an active lab needs MFA on (D-37, REQ-ACC-15,
    // architecture/21 §5 and 04 §4.6, SEC-C-35). So does everyone in a lab that
    // asks for it, whatever its status (REQ-SET-08).
    const roleNeedsMfa =
      (membership.roles.has('lab_admin') || membership.roles.has('auditor')) &&
      membership.tenantStatus === 'active';
    if ((roleNeedsMfa || membership.labRequiresMfa) && session.aal < 2) {
      throw new AppError('MFA_ENROLMENT_REQUIRED');
    }
    if (access === 'read_only') throw new AppError('LAB_READ_ONLY');
    if (!membership.permissions.has(contract.access.permission)) throw new AppError('FORBIDDEN');
    if (contract.stepUp && !isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
    return {
      session,
      lab: {
        labId,
        membershipId: membership.membershipId,
        roles: membership.roles,
        permissions: membership.permissions,
      },
    };
  }

  function idempotencyKey(request: FastifyRequest): string {
    const key = request.headers[HEADERS.idempotencyKey];
    if (key === undefined) throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
    if (typeof key !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw new AppError('IDEMPOTENCY_KEY_INVALID');
    }
    return key;
  }

  app.route({
    method: contract.method,
    url: API_PREFIX + contract.path,
    config: { [ROUTE_MARK]: contract },
    ...(contract.maxBodyBytes ? { bodyLimit: contract.maxBodyBytes } : {}),
    handler: async (request, reply) => {
      const { session, lab } = await authorise(request, reply);

      if (hasTenantKey(request.query) || hasTenantKey(request.body)) {
        throw new AppError('TENANT_IN_BODY');
      }
      const paramResult = params.safeParse(request.params);
      if (!paramResult.success) throw new AppError('NOT_FOUND');
      const query: unknown = contract.query
        ? parse(contract.query, request.query, 'query')
        : parse(NO_QUERY, request.query, 'query');
      let body: unknown;
      if (contract.body) body = parse(contract.body, request.body, 'body');
      else if (request.body !== undefined && request.body !== null) {
        throw new AppError('VALIDATION_FAILED', [
          { pointer: '/body', code: 'unexpected_body', message: 'This request takes no body.' },
        ]);
      }

      const input = {
        params: paramResult.data,
        query,
        body,
        request,
        reply,
        ...(session ? { session } : {}),
        ...(lab ? { lab } : {}),
      };
      const run = async (db?: TenantDb): Promise<unknown> => {
        const result = await handler({ ...input, ...(db ? { db } : {}) } as HandlerInput<C>);
        const answer = contract.response.parse(result);
        const recorded = contract.recordsItself === true;
        if (db && reads && !recorded && (contract.recordsView || lab?.roles.has('auditor'))) {
          await recordRead(db, readEvent(contract, paramResult.data as Record<string, string>));
        }
        return answer;
      };

      let outcome: Outcome;
      if (!lab || !session) {
        outcome = { status, body: await run(), replayed: false };
      } else {
        const ctx: TenantContext = {
          tenantId: lab.labId,
          userId: session.userId,
          requestId: request.id,
        };
        if (!contract.idempotent) {
          outcome = {
            status,
            body: await deps.database.withTenant(ctx, (db) => run(db)),
            replayed: false,
          };
        } else {
          const key = idempotencyKey(request);
          const requestHash = createHash('sha256')
            .update(
              canonicalJson({
                method: contract.method,
                path: contract.path,
                lab: lab.labId,
                params: paramResult.data,
                query,
                body,
              }),
            )
            .digest('hex');
          const attempt = (): Promise<Outcome> =>
            deps.database.withTenant(ctx, async (db) => {
              const stored = await findStoredResponse(db, key);
              if (stored) {
                if (stored.requestHash !== requestHash)
                  throw new AppError('IDEMPOTENCY_KEY_REUSED');
                return { status: stored.statusCode, body: stored.response, replayed: true };
              }
              const fresh = await run(db);
              await saveStoredResponse(db, {
                key,
                requestHash,
                statusCode: status,
                response: fresh,
              });
              return { status, body: fresh, replayed: false };
            });
          try {
            outcome = await attempt();
          } catch (error) {
            // Another request with this key committed first. Ours rolled back
            // in full, so answer with what the first one stored.
            if (!isDuplicateKey(error)) throw error;
            outcome = await attempt();
          }
          reply.header(HEADERS.replayed, String(outcome.replayed));
        }
      }

      reply.code(outcome.status);
      return outcome.status === 204 ? reply.send() : reply.send(outcome.body);
    },
  });
}
