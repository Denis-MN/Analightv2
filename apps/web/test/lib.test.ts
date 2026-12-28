// The small rules behind the web shell. REQ-ACC-04, ACC-05, ACC-14, ACC-18.
import { createHmac } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { captchaChallenge, me, ROLE_KEYS, USUAL_NAMES } from '@labflow/contracts';
import { createChallenge, verifySolution } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { WEB_SECURITY_HEADERS } from '../security-headers.js';
import { solveCaptcha } from '../src/features/auth/captcha.js';
import { NAV_ITEMS, visibleItems } from '../src/features/workspace/navigation.js';
import { ApiError, call, handleSessionProblems, setCsrfToken } from '../src/shared/lib/api.js';
import { clock, idlePhase, keepAliveMs } from '../src/shared/lib/idle.js';
import { initials, roleNames } from '../src/shared/lib/labels.js';
import { safeReturnTo } from '../src/shared/lib/return-to.js';
import { lock, PRODUCT_NAME } from '@labflow/contracts';
import { FakeApi, meAs, problem } from './fake-api.js';

let api: FakeApi;
beforeEach(() => {
  setCsrfToken(null);
  api = new FakeApi();
});
afterEach(() => {
  handleSessionProblems(() => undefined);
  vi.unstubAllGlobals();
});

describe('API client', () => {
  it('fetches a new CSRF token and tries again, once', async () => {
    setCsrfToken('stale');
    let tries = 0;
    api.on('POST /auth/lock', () => {
      tries += 1;
      return tries === 1 ? problem('CSRF_FAILED') : { status: 204 };
    });
    await expect(call(lock)).resolves.toBeNull();
    expect(tries).toBe(2);
    api.on('POST /auth/lock', problem('CSRF_FAILED'));
    await expect(call(lock)).rejects.toMatchObject({ code: 'CSRF_FAILED' });
    expect(api.calls('POST /auth/lock')).toHaveLength(4);
  });

  it('marks polling, and sends no CSRF token on reads', async () => {
    api.on('GET /me', { body: meAs() });
    await call(me, { background: true });
    const names = Object.keys(api.sent[0]?.headers ?? {}).map((h) => h.toLowerCase());
    expect(names).toContain('x-labflow-background');
    expect(names).not.toContain('x-csrf-token');
  });

  it('refuses an answer the contract does not describe', async () => {
    api.on('GET /me', { body: { ...meAs(), surprise: true } });
    await expect(call(me)).rejects.toMatchObject({ code: 'BAD_ANSWER' });
  });

  it('turns a lost connection or a proxy page into one plain error', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('failed')));
    await expect(call(me)).rejects.toMatchObject({ code: 'NETWORK' });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('<html>', { status: 502 })));
    await expect(call(me)).rejects.toBeInstanceOf(ApiError);
  });

  it('reports a lost session once, unless the caller deals with it', async () => {
    const seen: string[] = [];
    handleSessionProblems((code) => seen.push(code));
    api.on('GET /me', problem('SESSION_LOCKED'));
    await expect(call(me)).rejects.toMatchObject({ code: 'SESSION_LOCKED' });
    await expect(call(me, { quiet: true })).rejects.toMatchObject({ code: 'SESSION_LOCKED' });
    expect(seen).toEqual(['SESSION_LOCKED']);
  });
});

describe('captcha', () => {
  it('solves a challenge the server accepts', async () => {
    const hmacSignatureSecret = createHmac('sha256', 'test').update('captcha').digest('hex');
    const challenge = await createChallenge({
      algorithm: 'PBKDF2/SHA-256',
      cost: 10,
      counter: 5,
      deriveKey,
      hmacSignatureSecret,
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(captchaChallenge.response.safeParse(challenge).success).toBe(true);
    api.on('GET /auth/captcha', { body: challenge });
    api.on(`GET ${captchaChallenge.path}`, { body: challenge });
    const answer = JSON.parse(atob(await solveCaptcha())) as {
      challenge: typeof challenge;
      solution: Parameters<typeof verifySolution>[0]['solution'];
    };
    const result = await verifySolution({ ...answer, deriveKey, hmacSignatureSecret });
    expect(result.verified).toBe(true);
  });
});

describe('idle clock', () => {
  const MINUTE = 60_000;
  it('warns 2 minutes before the limit the lab chose, also after a long sleep', () => {
    expect(idlePhase(0, 12.9 * MINUTE, 15 * MINUTE).kind).toBe('active');
    expect(idlePhase(0, 13 * MINUTE, 15 * MINUTE)).toEqual({ kind: 'warning', secondsLeft: 120 });
    expect(idlePhase(0, 15 * MINUTE, 15 * MINUTE).kind).toBe('expired');
    expect(idlePhase(0, 8 * 60 * MINUTE, 15 * MINUTE).kind).toBe('expired');
    expect(idlePhase(0, 3 * MINUTE, 5 * MINUTE).kind).toBe('warning');
    expect(idlePhase(0, 27 * MINUTE, 30 * MINUTE).kind).toBe('active');
    expect(keepAliveMs(5 * MINUTE)).toBe(MINUTE);
    expect(keepAliveMs(30 * MINUTE)).toBe(4 * MINUTE);
    expect(clock(112)).toBe('1:52');
    expect(clock(5)).toBe('0:05');
  });
});

describe('return address', () => {
  it.each(['/l/test-lab-a/dashboard', '/account/security/mfa', '/l/test-lab-a', '/invite'])(
    'allows %s',
    (path) => {
      expect(safeReturnTo(path)).toBe(path);
    },
  );
  it.each([
    'https://example.test/l/x',
    '//example.test',
    '/\\example.test',
    '/login',
    '/invite/x',
    '/invite#t=x',
    '/invited',
    '/l/x/../../login',
    '/l/x?next=//example.test',
    'javascript:alert(1)',
    `/l/${'a/'.repeat(300)}`,
    null,
    7,
  ])('refuses %s', (value) => {
    expect(safeReturnTo(value)).toBeUndefined();
  });
});

describe('navigation', () => {
  const all = NAV_ITEMS.map((item) => ({ ...item, shipped: true }));
  it('follows permissions', () => {
    expect(visibleItems(['profile.self'], all).map((i) => i.key)).toEqual(['dashboard']);
    expect(visibleItems(['profile.self', 'members.read'], all).map((i) => i.key)).toEqual([
      'dashboard',
      'staff',
    ]);
    expect(visibleItems([], all)).toEqual([]);
  });
  it('hides what has not shipped, whatever the permissions', () => {
    const everything = NAV_ITEMS.map((i) => i.permission);
    expect(visibleItems(everything).every((i) => i.shipped)).toBe(true);
  });
});

describe('labels', () => {
  it('has words for every role and initials for any name', () => {
    expect(roleNames(ROLE_KEYS, USUAL_NAMES)).not.toMatch(/undefined|_/);
    expect(initials('Test Middle User')).toBe('TU');
    expect(initials('Test')).toBe('T');
    expect(initials('  ')).toBe('');
  });
});

describe('the name and the icons (D-90)', () => {
  const web = new URL('../', import.meta.url);
  const read = (path: string) => readFileSync(new URL(path, web), 'utf8');
  const files = readdirSync(new URL('public/brand/', web));

  it('says the same name everywhere it can not be read from the code', () => {
    const manifest = JSON.parse(read('public/brand/manifest.json')) as {
      name: string;
      icons: { src: string }[];
    };
    expect(manifest.name).toBe(PRODUCT_NAME);
    expect(read('index.html')).toContain(`<title>${PRODUCT_NAME}</title>`);
    for (const { src } of manifest.icons) expect(files).toContain(src);
  });

  it('asks only for pictures that are there, and that run nothing', () => {
    const pages = ['index.html', 'src/shared/ui/surface.tsx', 'src/features/workspace/shell.tsx'];
    const asked = pages.flatMap((p) => [...read(p).matchAll(/"\/brand\/([^"]+)"/g)].map((m) => m[1])); // prettier-ignore
    expect(asked.length).toBeGreaterThan(4);
    for (const file of asked) expect(files).toContain(file);
    for (const svg of files.filter((f) => f.endsWith('.svg'))) {
      expect(read(`public/brand/${svg}`), svg).not.toMatch(
        /<script|<foreignObject|href=|\son\w+=/i,
      );
    }
  });
});

describe('page headers and source rules', () => {
  it('has a CSP without inline code or other origins', () => {
    const csp = WEB_SECURITY_HEADERS['Content-Security-Policy'] ?? '';
    expect(csp).not.toMatch(/unsafe|\*|https?:/);
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('uses tokens only: no colour is written in the source', () => {
    const root = new URL('../src/', import.meta.url);
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) =>
      /\.(tsx?|css)$/.test(f),
    );
    expect(files.length).toBeGreaterThan(15);
    for (const file of files) {
      const text = readFileSync(new URL(file, root), 'utf8');
      expect(text, file).not.toMatch(/#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch)a?\(/i);
    }
  });

  it('keeps features apart, and network calls in one place (architecture/07 section 2)', () => {
    const root = new URL('../src/', import.meta.url);
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file)) continue;
      const text = readFileSync(new URL(file, root), 'utf8');
      if (file !== 'shared/lib/api.ts') expect(text, file).not.toMatch(/\bfetch\(|XMLHttpRequest/);
      if (file.startsWith('shared/')) expect(text, file).not.toMatch(/\/(features|app)\//);
      if (file.startsWith('features/')) {
        const outside = [...text.matchAll(/from '(\.\.\/[^']+)'/g)].map((m) => m[1]);
        expect(
          outside.filter((path) => !path?.startsWith('../../shared/')),
          file,
        ).toEqual([]);
      }
    }
  });

  it('never keeps anything but the last lab id in browser storage', () => {
    const root = new URL('../src/', import.meta.url);
    const writers = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) =>
        /setItem|document\.cookie|indexedDB/.test(readFileSync(new URL(f, root), 'utf8')),
      );
    expect(writers).toEqual(['shared/lib/last-lab.ts']);
  });
});
