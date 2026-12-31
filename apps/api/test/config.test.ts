// API settings (P0-06, SEC-B-10: exact https origins).
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const DB = {
  DATABASE_URL: 'postgres://labflow_app:x@localhost:5432/labflow',
  AUTH_SECRET: 'config-test-auth-secret-not-for-real',
  OUTBOX_SECRET: 'config-test-outbox-secret-not-for-real',
  REPORT_CHECK_KEY: 'config-test-check-key-not-for-real',
  MFA_KEYS: 'test:config-test-mfa-key-not-for-real-use',
  GOTRUE_ADMIN_TOKEN: 'config-test-admin-token-value',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'ke-local-1',
  S3_BUCKET: 'labflow-test',
  S3_ACCESS_KEY: 'config-test',
  S3_SECRET_KEY: 'config-test-storage-value',
};

describe('loadConfig', () => {
  it('uses local defaults', () => {
    expect(loadConfig(DB)).toEqual({
      host: '127.0.0.1',
      port: 3000,
      databaseUrl: DB.DATABASE_URL,
      webOrigins: ['http://localhost:5173'],
      trustedProxies: [],
      logLevel: 'info',
      authSecret: DB.AUTH_SECRET,
      outboxSecret: DB.OUTBOX_SECRET,
      reportCheckKey: DB.REPORT_CHECK_KEY,
      mfaKeys: DB.MFA_KEYS,
      goTrueUrl: 'http://localhost:9999',
      goTrueAdminToken: DB.GOTRUE_ADMIN_TOKEN,
      captchaCost: 1000,
      captchaMaxCounter: 5000,
      authMinResponseMs: 400,
      picturesUrl: 'http://127.0.0.1:3100',
      storage: {
        endpoint: DB.S3_ENDPOINT,
        region: DB.S3_REGION,
        bucket: DB.S3_BUCKET,
        accessKey: DB.S3_ACCESS_KEY,
        secretKey: DB.S3_SECRET_KEY,
      },
    });
  });

  it('reads a list of exact origins', () => {
    const c = loadConfig({ ...DB, WEB_ORIGINS: 'https://app.labflow.test, http://localhost:5173' });
    expect(c.webOrigins).toEqual(['https://app.labflow.test', 'http://localhost:5173']);
  });

  it.each([
    ['plain http to a real host', 'http://app.labflow.test'],
    ['a path', 'https://app.labflow.test/'],
    ['a wildcard', '*'],
  ])('refuses %s as an origin', (_label, value) => {
    expect(() => loadConfig({ ...DB, WEB_ORIGINS: value })).toThrow();
  });

  it('reads the proxies it may believe', () => {
    const c = loadConfig({ ...DB, TRUSTED_PROXIES: '172.30.77.10, 10.1.2.0/24,fd00::/64' });
    expect(c.trustedProxies).toEqual(['172.30.77.10', '10.1.2.0/24', 'fd00::/64']);
  });

  it.each(['true', '*', '0.0.0.0/0', '10.0.0.0/8', '::/0', '10.0.0.1/', '10.0.0.0/24/1', 'web'])(
    'refuses to trust %s (security/14)',
    (value) => {
      expect(() => loadConfig({ ...DB, TRUSTED_PROXIES: value })).toThrow(/TRUSTED_PROXIES/);
    },
  );

  it.each(['http://storage.example.test', 'https://storage.example.test/bucket', 'nope'])(
    'refuses %s as the storage address',
    (value) => {
      expect(() => loadConfig({ ...DB, S3_ENDPOINT: value })).toThrow(/S3_ENDPOINT/);
    },
  );

  it('refuses a short auth secret', () => {
    expect(() => loadConfig({ ...DB, AUTH_SECRET: 'too-short' })).toThrow(/AUTH_SECRET/);
    expect(() => loadConfig({ ...DB, OUTBOX_SECRET: DB.AUTH_SECRET })).toThrow(
      'OUTBOX_SECRET must not be AUTH_SECRET',
    );
    for (const same of [DB.AUTH_SECRET, DB.OUTBOX_SECRET]) {
      expect(() => loadConfig({ ...DB, REPORT_CHECK_KEY: same })).toThrow('a value of its own');
    }
  });

  it('names missing settings without printing values', () => {
    expect(() => loadConfig({ API_PORT: 'x' })).toThrow(
      'API settings missing or invalid: API_PORT, DATABASE_URL, AUTH_SECRET, OUTBOX_SECRET, REPORT_CHECK_KEY, MFA_KEYS, GOTRUE_ADMIN_TOKEN, S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY',
    );
  });
});

describe('the database login (P0-10a, security/21 Q3, SEC-C-22)', () => {
  const as = (user: string) => ({
    ...DB,
    DATABASE_URL: `postgres://${user}:x@localhost:5432/labflow`,
  });

  it.each([
    'labflow_jobs',
    'labflow_owner',
    'labflow_auth',
    'labflow_jobs.staging',
    'labflow%5Fjobs',
  ])('refuses to start as %s, and does not repeat the value', (user) => {
    expect(() => loadConfig(as(user))).toThrow(
      new Error('API settings missing or invalid: DATABASE_URL'),
    );
  });

  it('accepts labflow_app behind a pooler', () => {
    expect(() => loadConfig(as('labflow_app.staging'))).not.toThrow();
  });
});
