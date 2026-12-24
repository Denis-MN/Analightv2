// Identity building blocks (P0-07, architecture/21, security/15).
// REQ-ACC-12 (password rule), ACC-14 (captcha, throttle), ACC-15 (TOTP,
// backup codes). All values are synthetic.
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { bundledList, pwnedRange } from '../src/identity/breached.js';
import { altcha } from '../src/identity/captcha.js';
import { goTrue, IdentityProviderError } from '../src/identity/idp.js';
import { checkPasswordRule } from '../src/identity/password-policy.js';
import {
  newRecoveryCodes,
  normaliseRecoveryCode,
  recoveryCodeDigest,
} from '../src/identity/recovery-codes.js';
import { createIdentityKeys, newToken, sameString, tokenDigest } from '../src/identity/secrets.js';
import { retryAfterSeconds, throttleKeys } from '../src/identity/throttle.js';
import {
  enrolmentQr,
  groupedSecret,
  newTotpSecret,
  totpCodeAt,
  verifyTotp,
} from '../src/identity/totp.js';

const AUTH_SECRET = 'unit-test-auth-secret-not-for-real-use';
const MFA_KEYS = 'k2:unit-test-mfa-key-two-not-for-real-use,k1:unit-test-mfa-key-one-not-for-real';
const keys = createIdentityKeys(AUTH_SECRET, MFA_KEYS);

describe('secrets', () => {
  it('gives each purpose its own key', () => {
    expect(keys.mac('csrf', 'x')).not.toBe(keys.mac('throttle', 'x'));
    expect(keys.mac('csrf', 'x')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses short secrets and malformed MFA keys', () => {
    expect(() => createIdentityKeys('short', MFA_KEYS)).toThrow(/AUTH_SECRET/);
    expect(() =>
      createIdentityKeys(AUTH_SECRET, 'no-colon-here-and-long-enough-secret-value'),
    ).toThrow(/MFA_KEYS/);
    expect(() => createIdentityKeys(AUTH_SECRET, 'k1:short')).toThrow(/MFA_KEYS/);
  });

  it('encrypts TOTP secrets with the first key and reads with any', () => {
    const { secretEnc, keyId } = keys.encryptMfaSecret('JBSWY3DPEHPK3PXP');
    expect(keyId).toBe('k2');
    expect(secretEnc).toMatch(/^[A-Za-z0-9_-]{40,200}$/);
    expect(keys.decryptMfaSecret(secretEnc, keyId)).toBe('JBSWY3DPEHPK3PXP');
    const older = createIdentityKeys(AUTH_SECRET, 'k1:unit-test-mfa-key-one-not-for-real');
    const old = older.encryptMfaSecret('JBSWY3DPEHPK3PXP');
    expect(keys.decryptMfaSecret(old.secretEnc, 'k1')).toBe('JBSWY3DPEHPK3PXP');
  });

  it('refuses tampered data, a wrong key id or an unknown one', () => {
    const { secretEnc } = keys.encryptMfaSecret('JBSWY3DPEHPK3PXP');
    const flipped = `${secretEnc.slice(0, -2)}${secretEnc.endsWith('AA') ? 'BB' : 'AA'}`;
    expect(keys.decryptMfaSecret(flipped, 'k2')).toBeNull();
    expect(keys.decryptMfaSecret(secretEnc, 'k1')).toBeNull();
    expect(keys.decryptMfaSecret(secretEnc, 'k9')).toBeNull();
  });

  it('makes random tokens and stable digests', () => {
    const t = newToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(t);
    expect(tokenDigest(t)).toBe(tokenDigest(t));
    expect(sameString('abc', 'abc')).toBe(true);
    expect(sameString('abc', 'abd')).toBe(false);
    expect(sameString('abc', 'abcd')).toBe(false);
  });
});

describe('password rule (D-27, security/15 C4)', () => {
  const ctx = { mfaEnabled: false, email: 'tester@example.test', fullName: 'Synthetic Person' };

  it('needs 15 characters without MFA and 10 with it', () => {
    expect(checkPasswordRule('a'.repeat(14), ctx)).toEqual(['too_short']);
    expect(checkPasswordRule('a'.repeat(15), ctx)).toEqual([]);
    expect(checkPasswordRule('a'.repeat(10), { ...ctx, mfaEnabled: true })).toEqual([]);
    expect(checkPasswordRule('a'.repeat(9), { ...ctx, mfaEnabled: true })).toEqual(['too_short']);
  });

  it('accepts 64 characters and refuses 65', () => {
    expect(checkPasswordRule('b'.repeat(64), ctx)).toEqual([]);
    expect(checkPasswordRule('b'.repeat(65), ctx)).toEqual(['too_long']);
  });

  it('refuses over 72 bytes even under 64 characters, never cutting it', () => {
    const euro = '€'.repeat(25); // 25 characters, 75 bytes
    expect(checkPasswordRule(euro, ctx)).toEqual(['too_many_bytes']);
    expect(checkPasswordRule('€'.repeat(24), ctx)).toEqual([]);
  });

  it('counts characters, not UTF-16 units', () => {
    expect(checkPasswordRule('😀'.repeat(15), ctx)).toEqual([]);
    expect(checkPasswordRule('😀'.repeat(14), ctx)).toEqual(['too_short']);
  });

  it('refuses the email local part, the name or the lab name', () => {
    expect(checkPasswordRule('my-TESTER-password-long', ctx)).toEqual(['contains_personal']);
    expect(checkPasswordRule('synthetic-horse-battery', ctx)).toEqual(['contains_personal']);
    expect(
      checkPasswordRule('kilimanjaro-lab-staple', { ...ctx, labName: 'Kilimanjaro Labs' }),
    ).toEqual(['contains_personal']);
    // Parts under 4 characters are ignored.
    expect(
      checkPasswordRule('ab-correct-horse-staple', { mfaEnabled: false, email: 'ab@example.test' }),
    ).toEqual([]);
  });

  it('the bundled list is a real one: common entries in, first and last found (SEC-C-33)', async () => {
    const list = bundledList();
    for (const p of ['1234567890', 'qwertyuiop', 'password123', 'iloveyou123', '1qaz2wsx3edc']) {
      expect(await list.isBreached(p), p).toBe(true);
    }
    const file = readFileSync(new URL('../assets/breached-passwords.bin', import.meta.url));
    expect(file.length).toBe(100_000 * 8);
    // Sorted with no repeats, or the search would miss entries.
    for (let i = 8; i < file.length; i += 8) {
      if (file.compare(file, i - 8, i, i, i + 8) !== 1)
        throw new Error(`out of order at ${String(i)}`);
    }
  });

  it('the bundled breached list matches case-insensitively', async () => {
    const list = bundledList(['synthetic-breached-entry']);
    expect(await list.isBreached('Password1234')).toBe(true);
    expect(await list.isBreached('SYNTHETIC-breached-entry')).toBe(true);
    expect(await list.isBreached('glossy-penguin-ladder-77')).toBe(false);
  });
});

describe('Pwned Passwords range API (SP-01, REQ-ACC-12)', () => {
  // A synthetic password; its hash suffix is planted in a fake response.
  const pw = 'synthetic-pwned-check-1';
  const sha1 = createHash('sha1').update(pw).digest('hex').toUpperCase();

  function fakeFetch(body: string, status = 200) {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const f = ((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(body, { status }));
    }) as typeof fetch;
    return { f, calls };
  }

  it('sends only the 5 character prefix, padded, and finds a match', async () => {
    const { f, calls } = fakeFetch(
      `0000000000000000000000000000000000A:0\r\n${sha1.slice(5)}:12\r\n`,
    );
    const check = pwnedRange({ fallback: bundledList(), fetch: f });
    expect(await check.isBreached(pw)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`);
    expect(calls[0]?.url).not.toContain(sha1.slice(5));
    expect(calls[0]?.init?.headers).toEqual({ 'Add-Padding': 'true' });
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('ignores padding rows with a count of 0', async () => {
    const { f } = fakeFetch(`${sha1.slice(5)}:0\r\n`);
    expect(await pwnedRange({ fallback: bundledList(), fetch: f }).isBreached(pw)).toBe(false);
  });

  it('falls back to the bundled list when down, slow or erroring, silently', async () => {
    const down = (() => Promise.reject(new Error('network'))) as typeof fetch;
    const slow = ((_u: string, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => {
          rej(new Error('aborted'));
        });
      })) as typeof fetch;
    const { f: error } = fakeFetch('', 503);
    for (const f of [down, slow, error]) {
      const check = pwnedRange({ fallback: bundledList(), fetch: f, timeoutMs: 20 });
      expect(await check.isBreached('password123')).toBe(true);
      expect(await check.isBreached(pw)).toBe(false);
    }
  });

  it('skips the call when the bundled list already knows the password', async () => {
    const { f, calls } = fakeFetch('');
    expect(await pwnedRange({ fallback: bundledList(), fetch: f }).isBreached('password123')).toBe(
      true,
    );
    expect(calls).toHaveLength(0);
  });
});

describe('backup codes', () => {
  it('makes 8 distinct codes that read back leniently', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) expect(c).toMatch(/^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/);
    const first = codes[0] ?? '';
    const typed = ` ${first.toLowerCase().replace('-', ' ')} `;
    expect(normaliseRecoveryCode(typed)).toBe(first.replace('-', ''));
    expect(recoveryCodeDigest(keys, typed)).toBe(recoveryCodeDigest(keys, first));
  });

  it('refuses anything that can not be a code', () => {
    expect(normaliseRecoveryCode('ABCDE-FGHI')).toBeNull();
    expect(normaliseRecoveryCode('ABCDE-FGHI0')).toBeNull();
    expect(normaliseRecoveryCode('ABCDE-FGHIO')).toBeNull();
    expect(() => recoveryCodeDigest(keys, 'nope')).toThrow();
  });
});

describe('TOTP (security/15 answer 2)', () => {
  const secret = newTotpSecret();
  const now = 1_800_000_000_000;
  const step = Math.floor(now / 30_000);

  it('accepts the current code and one step either side', () => {
    expect(verifyTotp(secret, totpCodeAt(secret, now), now, 0)).toBe(step);
    expect(verifyTotp(secret, totpCodeAt(secret, now - 30_000), now, 0)).toBe(step - 1);
    expect(verifyTotp(secret, totpCodeAt(secret, now + 30_000), now, 0)).toBe(step + 1);
    expect(verifyTotp(secret, totpCodeAt(secret, now - 60_000), now, 0)).toBeNull();
  });

  it('refuses a step at or before the last accepted one', () => {
    const code = totpCodeAt(secret, now);
    expect(verifyTotp(secret, code, now, step)).toBeNull();
    expect(verifyTotp(secret, code, now, step - 1)).toBe(step);
  });

  it('accepts a space and refuses junk', () => {
    const code = totpCodeAt(secret, now);
    expect(verifyTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`, now, 0)).toBe(step);
    expect(verifyTotp(secret, '12345', now, 0)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now, 0)).toBeNull();
  });

  it('gives a grouped key and a QR image as a data URL', () => {
    expect(groupedSecret('ABCDEFGHIJ')).toBe('ABCD EFGH IJ');
    const qr = enrolmentQr(secret, 'tester@example.test');
    expect(qr).toMatch(/^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from(qr.split(',')[1] ?? '', 'base64').toString('utf8');
    expect(svg).toContain('<svg');
    expect(svg).not.toContain('<script');
  });
});

describe('captcha (security/15 answer 3)', () => {
  const captcha = altcha({ key: keys.key('captcha'), cost: 10, maxCounter: 50 });

  async function solved(nowMs: number): Promise<string> {
    const challenge = await captcha.challenge(nowMs);
    const solution = await solveChallenge({ challenge, deriveKey });
    if (!solution) throw new Error('no solution');
    return Buffer.from(JSON.stringify({ challenge, solution })).toString('base64');
  }

  it('accepts a solved challenge and gives a spend key', async () => {
    const now = Date.now();
    const result = await captcha.check(await solved(now), now);
    expect(result?.spendKey).toMatch(/^[0-9a-f]{64}$/);
    expect(result?.expiresAt.getTime()).toBeGreaterThan(now);
  });

  it('refuses an expired, tampered or foreign challenge', async () => {
    const now = Date.now();
    const payload = await solved(now);
    expect(await captcha.check(payload, now + 6 * 60_000)).toBeNull();
    // The proof is the derived key, checked against the signed one.
    const parsed = JSON.parse(Buffer.from(payload, 'base64').toString()) as {
      solution: { derivedKey: string };
    };
    const k = parsed.solution.derivedKey;
    parsed.solution.derivedKey = `${k.slice(0, -1)}${k.endsWith('0') ? '1' : '0'}`;
    expect(
      await captcha.check(Buffer.from(JSON.stringify(parsed)).toString('base64'), now),
    ).toBeNull();
    const other = altcha({
      key: createIdentityKeys('another-auth-secret-for-unit-tests-only', MFA_KEYS).key('captcha'),
      cost: 10,
      maxCounter: 50,
    });
    expect(await other.check(payload, now)).toBeNull();
    expect(await captcha.check('not base64 json', now)).toBeNull();
    expect(await captcha.check('x'.repeat(5000), now)).toBeNull();
  });
});

describe('throttle keys (security/15 C2)', () => {
  const t = throttleKeys(keys);

  it('are HMACs, the same for any case or padding of the email', () => {
    const k = t.accountLogin(' Tester@Example.test ');
    expect(k).toBe(t.accountLogin('tester@example.test'));
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(k).not.toBe(tokenDigest('tester@example.test'));
    expect(t.accountForgot('tester@example.test')).not.toBe(k);
  });

  it('turn a time into whole seconds to wait', () => {
    const now = new Date(1_000_000);
    expect(retryAfterSeconds(null, now)).toBe(0);
    expect(retryAfterSeconds(new Date(1_000_500), now)).toBe(1);
    expect(retryAfterSeconds(new Date(1_030_000), now)).toBe(30);
    expect(retryAfterSeconds(new Date(999_000), now)).toBe(0);
  });
});

describe('GoTrue adapter', () => {
  const USER = '6a1d2f9e-1111-4c3b-9a55-0123456789ab';

  function fakeFetch(
    replies: Record<string, { status: number; body?: unknown }>,
    calls: { url: string; init: RequestInit }[] = [],
  ): typeof fetch {
    return ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      const r = replies[path] ?? { status: 404 };
      return Promise.resolve(
        new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status }),
      );
    }) as unknown as typeof fetch;
  }

  it('checks a password, then revokes the tokens it got', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const idp = goTrue({
      url: 'http://gotrue.internal',
      adminToken: 'admin-token-for-unit-tests',
      fetch: fakeFetch(
        {
          '/token': { status: 200, body: { access_token: 'synthetic-access', user: { id: USER } } },
          '/logout': { status: 204 },
        },
        calls,
      ),
    });
    expect(await idp.checkPassword('tester@example.test', 'correct horse battery')).toBe(USER);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/token', '/logout']);
    expect((calls[1]?.init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer synthetic-access',
    );
  });

  it('gives null for a wrong password and an error for anything odd', async () => {
    const wrong = goTrue({
      url: 'http://gotrue.internal',
      adminToken: 'x',
      fetch: fakeFetch({ '/token': { status: 400, body: { error: 'invalid_grant' } } }),
    });
    expect(await wrong.checkPassword('a@example.test', 'nope')).toBeNull();
    const broken = goTrue({
      url: 'http://gotrue.internal',
      adminToken: 'x',
      fetch: fakeFetch({ '/token': { status: 500 } }),
    });
    await expect(broken.checkPassword('a@example.test', 'x')).rejects.toBeInstanceOf(
      IdentityProviderError,
    );
  });

  it('never echoes request details when unreachable', async () => {
    const idp = goTrue({
      url: 'http://gotrue.internal',
      adminToken: 'x',
      fetch: () => Promise.reject(new Error('secret-password in cause')),
    });
    await expect(idp.checkPassword('a@example.test', 'secret-password')).rejects.toThrow(
      /^login service unreachable$/,
    );
  });

  it('creates users with the admin token and a confirmed email', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const idp = goTrue({
      url: 'http://gotrue.internal/',
      adminToken: 'admin-token-for-unit-tests',
      fetch: fakeFetch({ '/admin/users': { status: 200, body: { id: USER } } }, calls),
    });
    expect(await idp.createUser('new@example.test', 'glossy-penguin-ladder-77')).toBe(USER);
    expect(JSON.parse(calls[0]?.init.body as string)).toMatchObject({ email_confirm: true });
    expect((calls[0]?.init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer admin-token-for-unit-tests',
    );
  });
});
