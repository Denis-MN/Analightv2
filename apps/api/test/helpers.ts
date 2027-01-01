// Test helpers for the API (P0-06, P0-07). Fakes stand in for sessions and
// memberships (P0-08). Ids are random, names are synthetic (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { PERMISSIONS, type Permission, type RoleKey, type TenantStatus } from '@labflow/contracts';
import {
  createCheckCodes,
  createEmailSealer,
  type Database,
  type Email,
  type IdentityEmail,
  type IdentityStore,
  type InvitationEmail,
  type TenantContext,
  type TenantDb,
} from '@labflow/db';
import { buildApp, type AppOptions } from '../src/app.js';
import { StorageError, type FileStorage } from '../src/files/storage.js';
import type { Authenticator, Membership, MembershipSource, Session } from '../src/http/guards.js';
import { bundledList } from '../src/identity/breached.js';
import { altcha } from '../src/identity/captcha.js';
import { emailQueue, type EmailQueue } from '../src/identity/email.js';
import { IdentityProviderError, type IdentityProvider } from '../src/identity/idp.js';
import { createIdentityKeys, type IdentityKeys } from '../src/identity/secrets.js';
import { cleanLogo, cleanRequestForm, cleanSignature } from '../src/pictures/clean.js';
import type { Pictures } from '../src/pictures/client.js';
import { sessionManager } from '../src/identity/sessions.js';
import type { IdentityDeps } from '../src/routes/auth.js';

/** The real cleaning, without the service around it. */
export const testPictures: Pictures = { cleanLogo, cleanRequestForm, cleanSignature };

export const WEB_ORIGIN = 'http://localhost:5173';
export const CSRF = 'a'.repeat(43);

export const SESSION_HEADER = 'x-test-user';
/** Optional: the session's state (default active). */
export const STATE_HEADER = 'x-test-state';
/** Optional: seconds since the last MFA code (no header: no MFA in this session). */
export const MFA_AGE_HEADER = 'x-test-mfa-age';
/** Optional: seconds since the session was created (default 60). */
export const SESSION_AGE_HEADER = 'x-test-session-age';

/** Signed in as whoever the x-test-user header names. */
export const headerSessions: Authenticator = {
  authenticate: (request) => {
    const user = request.headers[SESSION_HEADER];
    if (typeof user !== 'string') return Promise.resolve(null);
    const state = request.headers[STATE_HEADER];
    const mfaAge = request.headers[MFA_AGE_HEADER];
    const sessionAge = request.headers[SESSION_AGE_HEADER];
    const now = new Date();
    const session: Session = {
      userId: user,
      sessionId: randomUUID(),
      state: state === 'locked' || state === 'mfa_pending' ? state : 'active',
      aal: typeof mfaAge === 'string' ? 2 : 1,
      createdAt: new Date(
        now.getTime() - (typeof sessionAge === 'string' ? Number(sessionAge) : 60) * 1000,
      ),
      mfaVerifiedAt:
        typeof mfaAge === 'string' ? new Date(now.getTime() - Number(mfaAge) * 1000) : null,
      sharedComputer: false,
      expiresAt: new Date(now.getTime() + 3600_000),
      lastActivityAt: now,
      idleMinutes: 15,
      now,
    };
    return Promise.resolve(session);
  },
  lockIdle: () => Promise.resolve(),
};

export const TEST_AUTH_SECRET = 'api-test-auth-secret-not-for-real-use';
export const TEST_KEYS: IdentityKeys = createIdentityKeys(
  TEST_AUTH_SECRET,
  'test:api-test-mfa-key-not-for-real-use-only',
);

/** A login service in memory: email to { id, password }. */
export class FakeIdp implements IdentityProvider {
  readonly users = new Map<string, { id: string; password: string }>();
  down = false;
  checkPassword(email: string, password: string): Promise<string | null> {
    if (this.down) return Promise.reject(new IdentityProviderError('login service unreachable'));
    const u = this.users.get(email);
    return Promise.resolve(u?.password === password ? u.id : null);
  }
  createUser(email: string, password: string): Promise<string> {
    const id = randomUUID();
    this.users.set(email, { id, password });
    return Promise.resolve(id);
  }
  setPassword(userId: string, password: string): Promise<void> {
    for (const u of this.users.values()) if (u.id === userId) u.password = password;
    return Promise.resolve();
  }
  setEmail(userId: string, email: string): Promise<boolean> {
    if (this.down) return Promise.reject(new IdentityProviderError('login service unreachable'));
    const holder = this.users.get(email);
    if (holder) return Promise.resolve(holder.id === userId);
    const found = [...this.users].find(([, u]) => u.id === userId);
    if (found) {
      this.users.delete(found[0]);
      this.users.set(email, found[1]);
    }
    return Promise.resolve(true);
  }
  deleteUser(userId: string): Promise<void> {
    const found = [...this.users].find(([, u]) => u.id === userId);
    if (found) this.users.delete(found[0]);
    return Promise.resolve();
  }
}

/** The real outbox writer, which also remembers what it was asked to send. */
export class RecordingQueue implements EmailQueue {
  readonly sent: Email[] = [];
  private readonly real = emailQueue(createEmailSealer(TEST_AUTH_SECRET));
  async identity(store: IdentityStore, email: IdentityEmail): Promise<void> {
    await this.real.identity(store, email);
    this.sent.push(email);
  }
  async identityFromLab(db: TenantDb, email: IdentityEmail): Promise<void> {
    await this.real.identityFromLab(db, email);
    this.sent.push(email);
  }
  async invitation(db: TenantDb, id: string, email: InvitationEmail): Promise<void> {
    await this.real.invitation(db, id, email);
    this.sent.push(email);
  }
  last(kind: Email['kind'], to?: string): Email | undefined {
    return this.sent.filter((m) => m.kind === kind && (to === undefined || m.to === to)).at(-1);
  }
}

/** Identity wiring with fakes: an in-memory login service, cheap captcha. */
export function testIdentity(
  database: Database,
  overrides: Partial<IdentityDeps> = {},
): IdentityDeps & { idp: FakeIdp; email: RecordingQueue } {
  const email = new RecordingQueue();
  const idp = new FakeIdp();
  return {
    idp,
    keys: TEST_KEYS,
    captcha: altcha({ key: TEST_KEYS.key('captcha'), cost: 10, maxCounter: 20 }),
    breached: bundledList(),
    email,
    sessions: sessionManager({ database, keys: TEST_KEYS, email, webUrl: WEB_ORIGIN }),
    webUrl: WEB_ORIGIN,
    checkCodes: createCheckCodes('not-a-real-key-only-for-report-tests', WEB_ORIGIN),
    minResponseMs: 0,
    ...overrides,
  } as IdentityDeps & { idp: FakeIdp; email: RecordingQueue };
}

/** Object storage in memory. Links are made up and go nowhere. */
export class MemoryStorage implements FileStorage {
  readonly objects = new Map<string, Uint8Array>();
  down = false;
  reachable(): Promise<void> {
    return this.down ? Promise.reject(new Error('storage is down')) : Promise.resolve();
  }
  put(o: { key: string; body: Uint8Array }): Promise<string | null> {
    if (this.down) return Promise.reject(new StorageError('storage is down'));
    this.objects.set(o.key, o.body);
    return Promise.resolve(`v-${String(this.objects.size)}`);
  }
  get(o: { key: string }): Promise<Uint8Array> {
    const body = this.down ? undefined : this.objects.get(o.key);
    return body ? Promise.resolve(body) : Promise.reject(new StorageError('no such object'));
  }
  signedDownload(o: { key: string; expiresInSeconds: number; version?: string | null }) {
    return {
      url: `https://storage.example.test/${o.key}${o.version ? `?versionId=${o.version}` : ''}`,
      expiresAt: new Date(Date.now() + o.expiresInSeconds * 1000),
    };
  }
}

export class FakeMemberships implements MembershipSource {
  private readonly rows = new Map<string, Membership>();
  add(
    userId: string,
    labId: string,
    permissions: readonly Permission[] = PERMISSIONS,
    tenantStatus: TenantStatus = 'active',
    extra: {
      roles?: readonly RoleKey[];
      labSignoutAt?: Date | null;
      labRequiresMfa?: boolean;
    } = {},
  ): void {
    this.rows.set(`${userId}/${labId}`, {
      membershipId: randomUUID(),
      tenantStatus,
      roles: new Set(extra.roles ?? []),
      permissions: new Set(permissions),
      labSignoutAt: extra.labSignoutAt ?? null,
      labIdleMinutes: 15,
      labRequiresMfa: extra.labRequiresMfa ?? false,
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
  verifyLogin(): Promise<void> {
    return Promise.resolve();
  }
  readonly contexts: TenantContext[] = [];
  withTenant<T>(ctx: TenantContext, fn: (db: TenantDb) => Promise<T>): Promise<T> {
    this.contexts.push(ctx);
    return fn(NO_SQL);
  }
  withVisitor<T>(): Promise<T> {
    return Promise.reject(new Error('This test has no lab for a visitor'));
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
    identity: testIdentity(db),
    storage: new MemoryStorage(),
    pictures: testPictures,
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
