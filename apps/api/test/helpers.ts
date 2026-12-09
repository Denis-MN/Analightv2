// Test helpers for the API (P0-06). Fakes stand in for sessions (P0-07) and
// memberships (P0-08). Ids are random, names are synthetic (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { PERMISSIONS, type Permission, type TenantStatus } from '@labflow/contracts';
import type { Database, TenantContext, TenantDb } from '@labflow/db';
import { buildApp, type AppOptions } from '../src/app.js';
import type { Authenticator, Membership, MembershipSource } from '../src/http/guards.js';

export const WEB_ORIGIN = 'http://localhost:5173';
export const CSRF = 'a'.repeat(43);

export const SESSION_HEADER = 'x-test-user';

/** Signed in as whoever the x-test-user header names. */
export const headerSessions: Authenticator = {
  authenticate: (request) => {
    const user = request.headers[SESSION_HEADER];
    return Promise.resolve(typeof user === 'string' ? { userId: user } : null);
  },
};

export class FakeMemberships implements MembershipSource {
  private readonly rows = new Map<string, Membership>();
  add(
    userId: string,
    labId: string,
    permissions: readonly Permission[] = PERMISSIONS,
    tenantStatus: TenantStatus = 'active',
  ): void {
    this.rows.set(`${userId}/${labId}`, {
      membershipId: randomUUID(),
      tenantStatus,
      permissions: new Set(permissions),
    });
  }
  find(q: { userId: string; labId: string }): Promise<Membership | null> {
    return Promise.resolve(this.rows.get(`${q.userId}/${q.labId}`) ?? null);
  }
}

/** Unit tests never run SQL: any use of the handle fails loudly. */
const NO_SQL = new Proxy(
  {},
  {
    get() {
      throw new Error('This test has no database');
    },
  },
) as unknown as TenantDb;

/** A database that records each withTenant() context and runs fn without SQL. */
export class FakeDatabase implements Database {
  readonly contexts: TenantContext[] = [];
  withTenant<T>(ctx: TenantContext, fn: (db: TenantDb) => Promise<T>): Promise<T> {
    this.contexts.push(ctx);
    return fn(NO_SQL);
  }
  withIdentity<T>(): Promise<T> {
    return Promise.reject(new Error('This test has no identity store'));
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

export interface TestApp {
  app: FastifyInstance;
  db: FakeDatabase;
  memberships: FakeMemberships;
  logs: Record<string, unknown>[];
}

export function testApp(overrides: Partial<AppOptions> = {}): TestApp {
  const db = new FakeDatabase();
  const memberships = new FakeMemberships();
  const logs: Record<string, unknown>[] = [];
  const app = buildApp({
    database: db,
    authenticator: headerSessions,
    memberships,
    webOrigins: [WEB_ORIGIN],
    logLevel: 'info',
    logStream: { write: (line) => logs.push(JSON.parse(line) as Record<string, unknown>) },
    ...overrides,
  });
  return { app, db, memberships, logs };
}

/** A mutation with a matching CSRF cookie and header. */
export function send(
  app: FastifyInstance,
  options: InjectOptions & { user?: string },
): Promise<LightMyRequestResponse> {
  const { user, headers, ...rest } = options;
  return app.inject({
    ...rest,
    headers: {
      cookie: `__Host-labflow-csrf=${CSRF}`,
      'x-csrf-token': CSRF,
      ...(user ? { [SESSION_HEADER]: user } : {}),
      ...headers,
    },
  });
}
