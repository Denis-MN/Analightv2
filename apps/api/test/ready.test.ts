// Readiness and the address of the caller behind a proxy (P0-13, security/14).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readiness } from '../src/http/ready.js';
import { MemoryStorage, testApp, type TestApp } from './helpers.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.app.close();
  t = undefined;
});

const PROXY = '172.30.77.10';

describe('GET /ready', () => {
  it('says ok when the database and the storage answer', async () => {
    t = testApp();
    const r = await t.app.inject({ url: '/api/v1/ready' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'ok' });
    // Asked every few seconds, so a good answer leaves no log line.
    expect(t.logs.filter((l) => l['msg'] === 'request.completed')).toEqual([]);
  });

  it('is 503 when the storage is down, and says nothing about why', async () => {
    const storage = new MemoryStorage();
    storage.down = true;
    t = testApp({ storage });
    const r = await t.app.inject({ url: '/api/v1/ready' });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(r.body).not.toMatch(/storage/i);
    expect(t.logs).toContainEqual(expect.objectContaining({ statusCode: 503 }));
    // Liveness is a different question.
    expect((await t.app.inject({ url: '/api/v1/health' })).statusCode).toBe(200);
  });

  it('is 503 when the database is down', async () => {
    t = testApp();
    vi.spyOn(t.db, 'verifyLogin').mockRejectedValue(new Error('no database'));
    expect((await t.app.inject({ url: '/api/v1/ready' })).statusCode).toBe(503);
  });
});

describe('readiness()', () => {
  it('asks once for everyone, then again when the answer is old', async () => {
    let at = 0;
    const check = vi.fn(() => Promise.resolve());
    const ready = readiness([check], { keepMs: 100, now: () => at });
    expect(await Promise.all([ready(), ready(), ready()])).toEqual([true, true, true]);
    expect(check).toHaveBeenCalledTimes(1);
    at = 100;
    check.mockRejectedValueOnce(new Error('down'));
    expect(await ready()).toBe(false);
    at = 200;
    expect(await ready()).toBe(true);
  });

  it('gives up on a check that hangs', async () => {
    const ready = readiness([() => new Promise(() => undefined)], { timeoutMs: 10 });
    expect(await ready()).toBe(false);
  });
});

describe('the caller behind a proxy', () => {
  const from = async (app: TestApp['app'], remoteAddress: string, forwarded: string) => {
    const headers = { 'x-forwarded-for': forwarded };
    return (await app.inject({ url: '/api/v1/health', remoteAddress, headers })).statusCode;
  };

  it('counts each caller by itself when the proxy is named', async () => {
    t = testApp({ rateLimitPerMinute: 1, trustedProxies: [PROXY] });
    expect(await from(t.app, PROXY, '203.0.113.1')).toBe(200);
    expect(await from(t.app, PROXY, '203.0.113.2')).toBe(200);
    expect(await from(t.app, PROXY, '203.0.113.1')).toBe(429);
  });

  it('believes nobody else, so a made up address changes nothing', async () => {
    t = testApp({ rateLimitPerMinute: 1, trustedProxies: [PROXY] });
    expect(await from(t.app, '203.0.113.9', '203.0.113.1')).toBe(200);
    expect(await from(t.app, '203.0.113.9', '203.0.113.2')).toBe(429);
  });

  it('believes nobody by default', async () => {
    t = testApp({ rateLimitPerMinute: 1 });
    expect(await from(t.app, PROXY, '203.0.113.1')).toBe(200);
    expect(await from(t.app, PROXY, '203.0.113.2')).toBe(429);
  });
});
