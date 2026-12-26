// Route contract rules (P0-06, CTL-01, CTL-11, CTL-73, REQ-NFR-14).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_ROUTES } from './api.js';
import { buildOpenApi } from './openapi.js';
import { ContractError, defineRoute, paramsSchema, type RouteContract } from './routes.js';

const base: RouteContract = {
  id: 'testRoute',
  method: 'GET',
  path: '/labs/:labId/things',
  summary: 'Test only',
  access: { kind: 'lab', permission: 'patients.read' },
  response: z.strictObject({}),
};

const bad = (change: Partial<RouteContract> & Record<string, unknown>) => () =>
  defineRoute({ ...base, ...change });

describe('defineRoute', () => {
  it('accepts a well formed lab route', () => {
    expect(defineRoute(base).path).toBe('/labs/:labId/things');
  });

  it.each([
    ['no access rule (default deny)', { access: undefined }, /access must be declared/],
    ['a lab route outside /labs/:labId', { path: '/things' }, /must start with \/labs\/:labId/],
    [
      'a lab path without a lab permission',
      { access: { kind: 'user' } },
      /must declare a lab permission/,
    ],
    [
      'an unknown permission',
      { access: { kind: 'lab', permission: 'patients.delete' } },
      /unknown permission/,
    ],
    ['a name in the path', { path: '/labs/:labId/patients/Synthetic Person' }, /path segments/],
    [
      'a huge body',
      { method: 'POST', body: z.strictObject({}), maxBodyBytes: 2_000_000 },
      /ceiling/,
    ],
    ['a body size with no body', { maxBodyBytes: 1000 }, /needs a body/],
    ['a trailing slash', { path: '/labs/:labId/things/' }, /not end with/],
    ['a repeated parameter', { path: '/labs/:labId/x/:id/y/:id' }, /appears twice/],
    ['a bad id', { id: 'Test-Route' }, /camelCase/],
    [
      'a query key that could carry a name',
      { query: z.strictObject({ name: z.string() }) },
      /SAFE_QUERY_KEYS/,
    ],
    ['the q search parameter', { query: z.strictObject({ q: z.string() }) }, /SAFE_QUERY_KEYS/],
    ['a loose query schema', { query: z.object({ limit: z.string() }) }, /strict/],
    ['a body on GET', { body: z.strictObject({}) }, /take no body/],
    ['a loose body', { method: 'POST', body: z.object({}) }, /strict/],
    ['a loose response', { response: z.object({ id: z.string() }) }, /response objects/],
    [
      'a loose object nested in a response',
      { response: z.strictObject({ items: z.array(z.object({ id: z.string() })) }) },
      /response objects/,
    ],
    [
      'a loose object inside an optional response field',
      { response: z.strictObject({ next: z.looseObject({ id: z.string() }).optional() }) },
      /response objects/,
    ],
    [
      'tenant_id in the body',
      { method: 'POST', body: z.strictObject({ tenant_id: z.string() }) },
      /names a tenant/,
    ],
    [
      'a nested labId in the body',
      {
        method: 'POST',
        body: z.strictObject({ items: z.array(z.strictObject({ labId: z.string() })) }),
      },
      /names a tenant/,
    ],
    ['an idempotent GET', { idempotent: true }, /only lab POST/],
    ['a 204 with a body', { status: 204 }, /z.null/],
  ])('refuses %s', (_label, change, message) => {
    expect(bad(change as Record<string, unknown>)).toThrow(ContractError);
    expect(bad(change as Record<string, unknown>)).toThrow(message);
  });

  it('refuses :labId on a route that is not a lab route', () => {
    expect(() =>
      defineRoute({ ...base, path: '/platform/:labId', access: { kind: 'user' } }),
    ).toThrow(/only for lab routes/);
  });

  it.each([
    ['password', z.strictObject({ password: z.string() })],
    ['a nested code', z.strictObject({ items: z.array(z.strictObject({ mfaCode: z.string() })) })],
    ['a pin', z.strictObject({ PIN: z.string() })],
    ['a token', z.strictObject({ resetToken: z.string() })],
    ['an otp', z.strictObject({ otp: z.string() })],
    ['a secret', z.strictObject({ deep: z.strictObject({ clientSecret: z.string() }) })],
  ])('refuses an idempotent body carrying %s (SEC-C-28)', (_name, body) => {
    expect(() => defineRoute({ ...base, method: 'POST', idempotent: true, body })).toThrow(
      /idempotent body carries a credential/,
    );
  });

  it('accepts the same keys on a route that is not idempotent', () => {
    const body = z.strictObject({ password: z.string() });
    expect(defineRoute({ ...base, method: 'POST', body }).method).toBe('POST');
  });

  it('refuses an idempotent route that is not a lab route', () => {
    expect(() =>
      defineRoute({
        ...base,
        method: 'POST',
        path: '/things',
        access: { kind: 'user' },
        idempotent: true,
      }),
    ).toThrow(/only lab POST/);
  });
});

describe('path parameters', () => {
  it('are UUIDs and nothing else', () => {
    const schema = paramsSchema('/labs/:labId/patients/:patientId');
    expect(
      schema.safeParse({
        labId: '7d2c3f9a-1b4e-4c6d-8e9f-0a1b2c3d4e5f',
        patientId: '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
      }).success,
    ).toBe(true);
    expect(schema.safeParse({ labId: 'Synthetic', patientId: '0700000001' }).success).toBe(false);
  });
});

describe('the real route table', () => {
  it('has unique ids and unique method and path pairs', () => {
    expect(new Set(API_ROUTES.map((r) => r.id)).size).toBe(API_ROUTES.length);
    expect(new Set(API_ROUTES.map((r) => `${r.method} ${r.path}`)).size).toBe(API_ROUTES.length);
  });
});

describe('buildOpenApi', () => {
  it('describes routes, params, query, body, idempotency and errors', () => {
    const create = defineRoute({
      ...base,
      id: 'createThing',
      method: 'POST',
      path: '/labs/:labId/things',
      body: z.strictObject({ label: z.string() }),
      response: z.strictObject({ id: z.uuid() }),
      status: 201,
      idempotent: true,
    });
    const list = defineRoute({
      ...base,
      id: 'listThings',
      query: z.strictObject({ limit: z.coerce.number().int().max(100).optional() }),
    });
    const doc = buildOpenApi([create, list, ...API_ROUTES], { title: 'LabFlow', version: 'test' });
    const paths = doc['paths'] as Record<string, Record<string, Record<string, unknown>>>;
    const post = paths['/api/v1/labs/{labId}/things']?.['post'];
    expect(post?.['operationId']).toBe('createThing');
    expect(post?.['x-labflow-access']).toEqual({ kind: 'lab', permission: 'patients.read' });
    const names = (post?.['parameters'] as { name: string }[]).map((p) => p.name);
    expect(names).toEqual(['labId', 'Idempotency-Key', 'X-CSRF-Token']);
    expect(Object.keys(post?.['responses'] as object)).toEqual(['201', 'default']);
    const get = paths['/api/v1/labs/{labId}/things']?.['get'];
    expect(
      (get?.['parameters'] as { name: string; in: string }[]).map((p) => `${p.in}:${p.name}`),
    ).toEqual(['path:labId', 'query:limit']);
    expect(paths['/api/v1/health']?.['get']).toBeDefined();
  });
});
