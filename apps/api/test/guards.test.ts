// Lab and permission guards (P0-06, doc 05 section 2, CTL-01, CTL-10, CTL-11,
// REQ-TEN-01, REQ-TEN-02). Sessions and memberships are fakes until P0-07 and
// P0-08; the rules applied to their answers are the real ones.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_ROUTES, defineRoute, type RouteContract } from '@labflow/contracts';
import { labAccess } from '../src/http/guards.js';
import { addRoute, canonicalJson, hasTenantKey } from '../src/http/routes.js';
import { headerSessions, MFA_AGE_HEADER, send, testApp, type TestApp } from './helpers.js';

let t: TestApp;
afterEach(async () => {
  await t.app.close();
});

const readThing = defineRoute({
  id: 'testReadThing',
  method: 'GET',
  path: '/labs/:labId/test-things/:thingId',
  summary: 'Test only',
  access: { kind: 'lab', permission: 'patients.read' },
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).optional() }),
  // Strict: a field the contract doesn't list fails the request (security/15 C6).
  response: z.strictObject({ id: z.string(), label: z.string() }),
});

const createThing = defineRoute({
  id: 'testCreateThing',
  method: 'POST',
  path: '/labs/:labId/test-things',
  summary: 'Test only',
  access: { kind: 'lab', permission: 'patients.create' },
  body: z.strictObject({
    label: z.string().min(1).max(40),
    items: z.array(z.strictObject({ qty: z.number().int().positive() })).optional(),
  }),
  response: z.strictObject({ id: z.string() }),
  status: 201,
});

const whoAmI = defineRoute({
  id: 'testWhoAmI',
  method: 'GET',
  path: '/test-me',
  summary: 'Test only',
  access: { kind: 'user' },
  response: z.strictObject({ userId: z.string() }),
});

const TEST_ROUTES: readonly RouteContract[] = [readThing, createThing, whoAmI];

function withRoutes(): TestApp {
  t = testApp();
  const real = { database: t.db, authenticator: headerSessions, memberships: t.memberships };
  addRoute(t.app, real, readThing, ({ params }) =>
    // For one id, returns an extra field the contract doesn't list.
    Promise.resolve(
      (params.thingId === leakyThing
        ? { id: params.thingId, label: 'synthetic', secret: 'never-sent' }
        : { id: params.thingId, label: 'synthetic' }) as { id: string; label: string },
    ),
  );
  addRoute(t.app, real, createThing, () => Promise.resolve({ id: randomUUID() }));
  addRoute(t.app, real, whoAmI, ({ session }) => Promise.resolve({ userId: session.userId }));
  return t;
}

const user = randomUUID();
const labA = randomUUID();
const labB = randomUUID();
const thing: string = randomUUID();
const leakyThing: string = randomUUID();

describe('signed-in routes', () => {
  it('returns 401 without a session', async () => {
    withRoutes();
    const r = await t.app.inject({ url: '/api/v1/test-me' });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('treats a session with a malformed user id as no session', async () => {
    withRoutes();
    const r = await t.app.inject({ url: '/api/v1/test-me', headers: { 'x-test-user': 'admin' } });
    expect(r.statusCode).toBe(401);
  });

  it('passes the session to the handler', async () => {
    withRoutes();
    const r = await t.app.inject({ url: '/api/v1/test-me', headers: { 'x-test-user': user } });
    expect(r.json()).toEqual({ userId: user });
  });
});

describe('lab routes', () => {
  const url = (lab: string, id = thing): string => `/api/v1/labs/${lab}/test-things/${id}`;
  const get = (lab: string, who: string | null = user, id: string = thing) =>
    t.app.inject({ url: url(lab, id), headers: who ? { 'x-test-user': who } : {} });

  it('returns 401 before saying anything about the lab', async () => {
    withRoutes();
    expect((await get(labA, null)).statusCode).toBe(401);
  });

  it('returns 404 for a lab the user is not a member of', async () => {
    withRoutes();
    t.memberships.add(user, labA);
    const r = await get(labB);
    expect(r.statusCode).toBe(404);
    expect(r.json()).toMatchObject({ code: 'LAB_NOT_FOUND' });
    expect(t.db.contexts).toEqual([]);
  });

  it('returns 404 for a lab id that is not a UUID', async () => {
    withRoutes();
    expect((await get('not-a-uuid')).json()).toMatchObject({ code: 'LAB_NOT_FOUND' });
  });

  it.each(['deactivated', 'closed'] as const)('hides a %s lab', async (status) => {
    withRoutes();
    t.memberships.add(user, labA, undefined, status);
    expect((await get(labA)).json()).toMatchObject({ code: 'LAB_NOT_FOUND' });
  });

  it.each(['suspended', 'restoring'] as const)('makes a %s lab read only', async (status) => {
    withRoutes();
    t.memberships.add(user, labA, undefined, status);
    expect((await get(labA)).statusCode).toBe(200);
    const r = await send(t.app, {
      method: 'POST',
      url: `/api/v1/labs/${labA}/test-things`,
      user,
      payload: { label: 'x' },
    });
    expect(r.json()).toMatchObject({ code: 'LAB_READ_ONLY' });
  });

  it('returns 403 without the route permission', async () => {
    withRoutes();
    t.memberships.add(user, labA, ['patients.create']);
    expect((await get(labA)).json()).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('runs the handler in withTenant with the lab from the path', async () => {
    withRoutes();
    t.memberships.add(user, labA, ['patients.read']);
    const r = await t.app.inject({
      url: url(labA),
      headers: { 'x-test-user': user, 'x-request-id': 'req-guard-1' },
    });
    expect(r.statusCode).toBe(200);
    expect(t.db.contexts).toEqual([{ tenantId: labA, userId: user, requestId: 'req-guard-1' }]);
  });

  it('sends only the fields the contract lists', async () => {
    withRoutes();
    t.memberships.add(user, labA);
    expect((await get(labA)).json()).toEqual({ id: thing, label: 'synthetic' });
  });

  it('fails with 500, sending nothing, when a handler returns an unlisted field', async () => {
    withRoutes();
    t.memberships.add(user, labA);
    const r = await get(labA, user, leakyThing);
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toContain('never-sent');
    expect(r.body).not.toContain('secret');
  });

  it('returns 404 for a resource id that is not a UUID', async () => {
    withRoutes();
    t.memberships.add(user, labA);
    expect((await get(labA, user, 'Synthetic-Person')).json()).toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each([
    ['tenant_id', { label: 'x', tenant_id: labB }],
    ['tenantId', { label: 'x', tenantId: labB }],
    ['labId', { label: 'x', labId: labB }],
    ['a nested lab_id', { label: 'x', items: [{ qty: 1, lab_id: labB }] }],
  ])('refuses a body with %s (CTL-01)', async (_label, payload) => {
    withRoutes();
    t.memberships.add(user, labA);
    const r = await send(t.app, {
      method: 'POST',
      url: `/api/v1/labs/${labA}/test-things`,
      user,
      payload,
    });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ code: 'TENANT_IN_BODY' });
    expect(t.db.contexts).toEqual([]);
  });

  it('refuses tenant_id in the query (CTL-01)', async () => {
    withRoutes();
    t.memberships.add(user, labA);
    const r = await t.app.inject({
      url: `${url(labA)}?tenant_id=${labB}`,
      headers: { 'x-test-user': user },
    });
    expect(r.json()).toMatchObject({ code: 'TENANT_IN_BODY' });
  });

  it('returns field errors with fixed text and never echoes unknown keys', async () => {
    withRoutes();
    t.memberships.add(user, labA);
    const r = await send(t.app, {
      method: 'POST',
      url: `/api/v1/labs/${labA}/test-things`,
      user,
      payload: { label: '', items: [{ qty: -1 }], 'Synthetic Person': 'x' },
    });
    expect(r.statusCode).toBe(400);
    const body = r.json<{
      code: string;
      errors: { pointer: string; code: string; message: string }[];
    }>();
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.errors).toEqual(
      expect.arrayContaining([
        { pointer: '/body/label', code: 'too_small', message: 'Invalid value.' },
        { pointer: '/body/items/0/qty', code: 'too_small', message: 'Invalid value.' },
        { pointer: '/body', code: 'unrecognized_keys', message: 'Unknown field.' },
      ]),
    );
    expect(r.body).not.toContain('Synthetic');
  });

  it('refuses unknown query parameters', async () => {
    withRoutes();
    t.memberships.add(user, labA);
    const r = await t.app.inject({ url: `${url(labA)}?name=x`, headers: { 'x-test-user': user } });
    expect(r.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('refuses a body on a route that takes none', async () => {
    withRoutes();
    const noBody = defineRoute({
      id: 'testNoBody',
      method: 'POST',
      path: '/labs/:labId/test-actions',
      summary: 'Test only',
      access: { kind: 'lab', permission: 'patients.update' },
      response: z.null(),
      status: 204,
    });
    addRoute(
      t.app,
      {
        database: t.db,
        authenticator: headerSessions,
        memberships: t.memberships,
      },
      noBody,
      () => Promise.resolve(null),
    );
    t.memberships.add(user, labA);
    const withBody = await send(t.app, {
      method: 'POST',
      url: `/api/v1/labs/${labA}/test-actions`,
      user,
      payload: { x: 1 },
    });
    expect(withBody.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    const without = await send(t.app, {
      method: 'POST',
      url: `/api/v1/labs/${labA}/test-actions`,
      user,
    });
    expect(without.statusCode).toBe(204);
    expect(without.body).toBe('');
  });
});

describe('cross-lab probe over the route table (doc 10 check 4)', () => {
  // For every lab route: a member of lab A gets 404 under lab B's id, and a
  // body naming a tenant gets 400. Runs on the real table and on test routes.
  // The session has a fresh MFA code, so step-up routes reach the body check too.
  async function probe(routes: readonly RouteContract[]): Promise<string[]> {
    const failures: string[] = [];
    for (const route of routes.filter((r) => r.access.kind === 'lab')) {
      const path = (lab: string) =>
        `/api/v1${route.path.replace(':labId', lab).replace(/:[A-Za-z]+/g, randomUUID())}`;
      const cross = await send(t.app, {
        method: route.method,
        url: path(labB),
        user,
        ...(route.body ? { payload: {} } : {}),
        headers: { [MFA_AGE_HEADER]: '0' },
      });
      if (cross.statusCode !== 404)
        failures.push(`${route.id}: lab B gave ${String(cross.statusCode)}`);
      if (route.body) {
        const tenant = await send(t.app, {
          method: route.method,
          url: path(labA),
          user,
          payload: { tenant_id: labB },
          headers: { [MFA_AGE_HEADER]: '0' },
        });
        if (tenant.statusCode !== 400)
          failures.push(`${route.id}: tenant_id gave ${String(tenant.statusCode)}`);
      }
    }
    return failures;
  }

  it('passes for the planted test routes', async () => {
    withRoutes();
    t.memberships.add(user, labA);
    expect(await probe(TEST_ROUTES)).toEqual([]);
  });

  it('passes for every lab route in the real table', async () => {
    t = testApp();
    t.memberships.add(user, labA);
    expect(await probe(API_ROUTES)).toEqual([]);
  });
});

describe('labAccess', () => {
  it.each([
    ['active', 'POST', 'open'],
    ['pending_review', 'POST', 'open'],
    ['suspended', 'GET', 'open'],
    ['suspended', 'POST', 'read_only'],
    ['restoring', 'DELETE', 'read_only'],
    ['deactivated', 'GET', 'hidden'],
    ['closed', 'GET', 'hidden'],
  ] as const)('%s lab, %s: %s', (status, method, expected) => {
    expect(labAccess(status, method)).toBe(expected);
  });
});

describe('helpers', () => {
  it('finds tenant keys at any depth', () => {
    expect(hasTenantKey({ a: [{ b: { TENANT_ID: 1 } }] })).toBe(true);
    expect(hasTenantKey({ tenants: 1, labs: [] })).toBe(false);
  });

  it('writes canonical JSON with sorted keys', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { f: 2, e: 3 }], c: undefined } })).toBe(
      '{"a":{"d":[1,{"e":3,"f":2}]},"b":1}',
    );
  });
});
