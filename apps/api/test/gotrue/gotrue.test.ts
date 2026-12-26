// The login service adapter against the real local GoTrue (P0-07, REQ-ACC-21,
// SEC-C-02, SEC-C-06). Needs `docker compose --profile auth up -d --wait`.
// Run with `pnpm test:gotrue`. Users are synthetic (D-45).
import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { goTrue, IdentityProviderError } from '../../src/identity/idp.js';

const URL_ = process.env['GOTRUE_URL'] ?? 'http://localhost:9999';

/** The same token `pnpm auth:admin-token` prints. Local only. */
function adminToken(): string {
  const secret = process.env['GOTRUE_JWT_SECRET'];
  if (!secret) throw new Error('GOTRUE_JWT_SECRET is not set. Copy .env.example to .env');
  const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ role: 'service_role', iat: now, exp: now + 600 });
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

const email = () => `gotrue-${randomUUID().slice(0, 8)}@example.test`;
// Plainly fake and low entropy, so it never looks like a real secret (D-73).
const PASSWORD = 'aaaa-bbbb-cccc-dddd-1';

describe('GoTrue adapter, real service', () => {
  it('refuses public signup (REQ-ACC-21, CTL-23)', async () => {
    const r = await fetch(`${URL_}/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: email(), password: PASSWORD }),
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });

  it('creates a user, checks and changes the password', async () => {
    const idp = goTrue({ url: URL_, adminToken: adminToken() });
    const address = email();
    const id = await idp.createUser(address, PASSWORD);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await idp.checkPassword(address, PASSWORD)).toBe(id);
    expect(await idp.checkPassword(address, 'not-the-password-1')).toBeNull();
    expect(await idp.checkPassword(email(), PASSWORD)).toBeNull();
    await idp.setPassword(id, 'a-new-password-for-test');
    expect(await idp.checkPassword(address, PASSWORD)).toBeNull();
    expect(await idp.checkPassword(address, 'a-new-password-for-test')).toBe(id);
  });

  it('moves a user to a new email at once, and refuses one in use (P1-01a)', async () => {
    const idp = goTrue({ url: URL_, adminToken: adminToken() });
    const [before, after, taken] = [email(), email(), email()];
    const id = await idp.createUser(before, PASSWORD);
    await idp.createUser(taken, PASSWORD);
    expect(await idp.setEmail(id, taken)).toBe(false);
    expect(await idp.checkPassword(before, PASSWORD)).toBe(id);
    expect(await idp.setEmail(id, after)).toBe(true);
    expect(await idp.setEmail(id, after)).toBe(true);
    expect(await idp.checkPassword(after, PASSWORD)).toBe(id);
    expect(await idp.checkPassword(before, PASSWORD)).toBeNull();
    // The old address is free again for the way back.
    expect(await idp.setEmail(id, before)).toBe(true);
    expect(await idp.checkPassword(before, PASSWORD)).toBe(id);
  });

  it('takes back an account, so the address is free again (P1-01d)', async () => {
    const idp = goTrue({ url: URL_, adminToken: adminToken() });
    const address = email();
    const id = await idp.createUser(address, PASSWORD);
    await expect(idp.createUser(address, PASSWORD)).rejects.toThrow(IdentityProviderError);
    await idp.deleteUser(id);
    expect(await idp.checkPassword(address, PASSWORD)).toBeNull();
    expect(await idp.createUser(address, PASSWORD)).not.toBe(id);
    await expect(idp.deleteUser(randomUUID())).rejects.toThrow(IdentityProviderError);
  });

  it('revokes the password-grant session straight away', async () => {
    const seen: string[] = [];
    const spy: typeof fetch = async (input, init) => {
      const r = await fetch(input, init);
      const url = input instanceof Request ? input.url : input.toString();
      if (url.includes('grant_type=password')) {
        const body = (await r.clone().json()) as { access_token?: string };
        if (body.access_token) seen.push(body.access_token);
      }
      return r;
    };
    const idp = goTrue({ url: URL_, adminToken: adminToken(), fetch: spy });
    const address = email();
    await idp.createUser(address, PASSWORD);
    await idp.checkPassword(address, PASSWORD);
    expect(seen).toHaveLength(1);
    const user = await fetch(`${URL_}/user`, {
      headers: { authorization: `Bearer ${seen[0] ?? ''}` },
    });
    expect(user.status).toBeGreaterThanOrEqual(400);
  });

  it('keeps a 10 character floor (SEC-C-06)', async () => {
    const idp = goTrue({ url: URL_, adminToken: adminToken() });
    await expect(idp.createUser(email(), 'short-pw')).rejects.toBeInstanceOf(IdentityProviderError);
  });

  it('refuses a wrong admin token', async () => {
    const idp = goTrue({ url: URL_, adminToken: 'not-a-real-admin-token' });
    await expect(idp.createUser(email(), PASSWORD)).rejects.toBeInstanceOf(IdentityProviderError);
  });
});
