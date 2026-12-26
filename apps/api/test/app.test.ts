// The HTTP layer (P0-06, REQ-NFR-07, REQ-NFR-13, SEC-B-10, CTL-11, CTL-21,
// CTL-72, CTL-81): headers, CORS, CSRF, request ids, problem+json errors,
// default deny and what reaches the log.
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_ROUTES, defineRoute } from '@labflow/contracts';
import { addRoute } from '../src/http/routes.js';
import { SECURITY_HEADERS } from '../src/http/security.js';
import { BODY_LIMIT } from '../src/app.js';
import { CSRF, WEB_ORIGIN, send, testApp, type TestApp } from './helpers.js';

let t: TestApp;
afterEach(async () => {
  await t.app.close();
});

const echo = defineRoute({
  id: 'testEcho',
  method: 'POST',
  path: '/test-echo',
  summary: 'Test only',
  access: { kind: 'public' },
  body: z.strictObject({ note: z.string().max(20) }),
  response: z.strictObject({ ok: z.literal(true) }),
});

const boom = defineRoute({
  id: 'testBoom',
  method: 'GET',
  path: '/test-boom',
  summary: 'Test only',
  access: { kind: 'public' },
  response: z.null(),
});

function withTestRoutes(): TestApp {
  t = testApp();
  const deps = {
    database: t.db,
    authenticator: {
      authenticate: () => Promise.resolve(null),
      lockIdle: () => Promise.resolve(),
    },
    memberships: t.memberships,
  };
  addRoute(t.app, deps, echo, () => Promise.resolve({ ok: true as const }));
  addRoute(t.app, deps, boom, () => {
    // A message like a database error that quotes patient data.
    throw new Error('Key (phone)=(+254700000001) already exists for Synthetic Person');
  });
  return t;
}

describe('route table', () => {
  it('serves every contract in API_ROUTES', async () => {
    t = testApp();
    await t.app.ready();
    for (const r of API_ROUTES) {
      expect(t.app.hasRoute({ method: r.method, url: `/api/v1${r.path}` }), r.id).toBe(true);
    }
  });

  it('refuses a route registered without a contract (default deny)', () => {
    t = testApp();
    expect(() => t.app.get('/api/v1/sneaky', () => 'x')).toThrow(/has no contract/);
  });

  it('has no HEAD or OPTIONS routes of its own', async () => {
    t = testApp();
    await t.app.ready();
    expect(t.app.hasRoute({ method: 'HEAD', url: '/api/v1/health' })).toBe(false);
  });
});

describe('security headers', () => {
  it('sets the full set on success and on errors', async () => {
    t = testApp();
    for (const url of ['/api/v1/health', '/api/v1/missing']) {
      const r = await t.app.inject({ method: 'GET', url });
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        expect(r.headers[name], `${url} ${name}`).toBe(value);
      }
    }
  });
});

describe('request id', () => {
  it('echoes a well formed X-Request-Id', async () => {
    t = testApp();
    const r = await t.app.inject({
      url: '/api/v1/health',
      headers: { 'x-request-id': 'web-abc.123' },
    });
    expect(r.headers['x-request-id']).toBe('web-abc.123');
  });

  it('replaces a bad one with a new UUID', async () => {
    t = testApp();
    const r = await t.app.inject({
      url: '/api/v1/health',
      headers: { 'x-request-id': 'name=Synthetic Person' },
    });
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('CORS', () => {
  it('allows the web origin with credentials', async () => {
    t = testApp();
    const r = await t.app.inject({ url: '/api/v1/health', headers: { origin: WEB_ORIGIN } });
    expect(r.headers['access-control-allow-origin']).toBe(WEB_ORIGIN);
    expect(r.headers['access-control-allow-credentials']).toBe('true');
    expect(r.headers.vary).toContain('Origin');
  });

  it('gives no CORS headers to another origin', async () => {
    t = testApp();
    const r = await t.app.inject({
      url: '/api/v1/health',
      headers: { origin: 'https://evil.test' },
    });
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('answers a preflight from the web origin', async () => {
    t = testApp();
    const r = await t.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/anything',
      headers: { origin: WEB_ORIGIN, 'access-control-request-method': 'POST' },
    });
    expect(r.statusCode).toBe(204);
    expect(r.headers['access-control-allow-headers']).toContain('x-csrf-token');
    expect(r.headers['access-control-allow-headers']).toContain('idempotency-key');
  });

  it('refuses a preflight from another origin', async () => {
    t = testApp();
    const r = await t.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/health',
      headers: { origin: 'https://evil.test', 'access-control-request-method': 'POST' },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ code: 'ORIGIN_NOT_ALLOWED' });
  });
});

describe('CSRF', () => {
  it('issues a __Host- cookie and returns the same token', async () => {
    t = testApp();
    const r = await t.app.inject({ url: '/api/v1/csrf' });
    const { token } = r.json<{ token: string }>();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.headers['set-cookie']).toBe(
      `__Host-labflow-csrf=${token}; Path=/; Secure; HttpOnly; SameSite=Strict`,
    );
  });

  it('keeps an existing valid token', async () => {
    t = testApp();
    const r = await t.app.inject({
      url: '/api/v1/csrf',
      headers: { cookie: `__Host-labflow-csrf=${CSRF}` },
    });
    expect(r.json()).toEqual({ token: CSRF });
  });

  it.each([
    ['no token at all', {}],
    ['a header but no cookie', { 'x-csrf-token': CSRF }],
    ['a cookie but no header', { cookie: `__Host-labflow-csrf=${CSRF}` }],
    [
      'a header that differs',
      { cookie: `__Host-labflow-csrf=${CSRF}`, 'x-csrf-token': 'b'.repeat(43) },
    ],
    ['a short token', { cookie: '__Host-labflow-csrf=abc', 'x-csrf-token': 'abc' }],
  ])('refuses a mutation with %s', async (_label, headers) => {
    withTestRoutes();
    const r = await t.app.inject({
      method: 'POST',
      url: '/api/v1/test-echo',
      headers,
      payload: { note: 'x' },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ code: 'CSRF_FAILED' });
  });

  it('refuses a mutation from another origin even with a token', async () => {
    withTestRoutes();
    const r = await send(t.app, {
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { origin: 'https://evil.test' },
      payload: { note: 'x' },
    });
    expect(r.json()).toMatchObject({ code: 'ORIGIN_NOT_ALLOWED' });
  });

  it('accepts a mutation with a matching token from the web origin', async () => {
    withTestRoutes();
    const r = await send(t.app, {
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { origin: WEB_ORIGIN },
      payload: { note: 'x' },
    });
    expect(r.statusCode).toBe(200);
  });
});

describe('problem+json errors', () => {
  it('gives a 500 with no internal message or stack, and logs no message either', async () => {
    withTestRoutes();
    const r = await t.app.inject({ url: '/api/v1/test-boom' });
    expect(r.statusCode).toBe(500);
    expect(r.headers['content-type']).toContain('application/problem+json');
    const body = r.json<Record<string, unknown>>();
    expect(body).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'INTERNAL_ERROR',
      detail: 'Something went wrong. Quote the request id if you report it.',
      requestId: r.headers['x-request-id'],
    });
    const logged = JSON.stringify(t.logs);
    expect(logged).not.toContain('254700000001');
    expect(logged).not.toContain('Synthetic Person');
    const failure = t.logs.find((l) => l['msg'] === 'request.failed');
    expect(failure).toMatchObject({ errorClass: 'Error', requestId: r.headers['x-request-id'] });
    expect(failure?.['stack']).toEqual(expect.arrayContaining([expect.stringMatching(/^at /)]));
  });

  it.each([
    ['invalid JSON', 'application/json', '{"note":', 400, 'INVALID_JSON'],
    ['an empty JSON body', 'application/json', '', 400, 'INVALID_JSON'],
    [
      'a prototype key',
      'application/json',
      '{"__proto__":{"x":1},"note":"x"}',
      400,
      'INVALID_JSON',
    ],
    ['plain text', 'text/plain', 'note', 415, 'UNSUPPORTED_MEDIA_TYPE'],
    ['a form', 'application/x-www-form-urlencoded', 'note=x', 415, 'UNSUPPORTED_MEDIA_TYPE'],
  ])('maps %s to problem+json', async (_label, type, payload, status, code) => {
    withTestRoutes();
    const r = await send(t.app, {
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { 'content-type': type },
      payload,
    });
    expect(r.statusCode).toBe(status);
    expect(r.json()).toMatchObject({ code, status });
  });

  it('refuses a body over the limit', async () => {
    withTestRoutes();
    const r = await send(t.app, {
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ note: 'x'.repeat(BODY_LIMIT) }),
    });
    expect(r.statusCode).toBe(413);
    expect(r.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('gives 404 problem+json for an unknown path', async () => {
    t = testApp();
    const r = await t.app.inject({ url: '/api/v1/nothing-here' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('access log', () => {
  it('logs the route template and never the raw URL or query', async () => {
    t = testApp();
    await t.app.inject({ url: '/api/v1/health?name=Synthetic%20Person&phone=0700000001' });
    await t.app.inject({ url: '/api/v1/patients/0700000001?name=Synthetic' });
    const lines = t.logs.filter((l) => l['msg'] === 'request.completed');
    expect(lines.map((l) => l['route'])).toEqual(['/api/v1/health', 'unmatched']);
    const all = JSON.stringify(t.logs);
    expect(all).not.toContain('Synthetic');
    expect(all).not.toContain('0700000001');
  });

  it('turns a free text log message into [redacted]', async () => {
    t = testApp();
    await t.app.ready();
    t.app.log.info('patient Synthetic Person arrived');
    t.app.log.error(new Error('Synthetic Person, 0700000001'));
    t.app.log.info({ patientName: 'Synthetic Person', tenantId: 'not-a-uuid' }, 'test.event');
    const all = JSON.stringify(t.logs);
    expect(all).not.toContain('Synthetic');
    expect(all).not.toContain('0700000001');
    expect(t.logs.at(-1)).toMatchObject({
      msg: 'test.event',
      patientName: '[redacted]',
      tenantId: '[redacted]',
    });
  });
});

describe('rate limit', () => {
  it('answers 429 problem+json with Retry-After past the ceiling', async () => {
    t = testApp({ rateLimitPerMinute: 3 });
    const codes: number[] = [];
    let last = await t.app.inject({ url: '/api/v1/health' });
    codes.push(last.statusCode);
    for (let i = 0; i < 3; i++) {
      last = await t.app.inject({ url: '/api/v1/health' });
      codes.push(last.statusCode);
    }
    expect(codes).toEqual([200, 200, 200, 429]);
    expect(last.json()).toMatchObject({ code: 'RATE_LIMITED', status: 429 });
    expect(last.headers['retry-after']).toBeDefined();
    expect(last.headers['content-security-policy']).toBe(
      SECURITY_HEADERS['content-security-policy'],
    );
  });
});
