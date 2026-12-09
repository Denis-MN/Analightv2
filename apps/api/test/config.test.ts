// API settings (P0-06, SEC-B-10: exact https origins).
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const DB = {
  DATABASE_URL: 'postgres://labflow_app:x@localhost:5432/labflow',
  AUTH_SECRET: 'config-test-auth-secret-not-for-real',
  MFA_KEYS: 'test:config-test-mfa-key-not-for-real-use',
  GOTRUE_ADMIN_TOKEN: 'config-test-admin-token-value',
};

describe('loadConfig', () => {
  it('uses local defaults', () => {
    expect(loadConfig(DB)).toEqual({
      host: '127.0.0.1',
      port: 3000,
      databaseUrl: DB.DATABASE_URL,
      webOrigins: ['http://localhost:5173'],
      logLevel: 'info',
      authSecret: DB.AUTH_SECRET,
      mfaKeys: DB.MFA_KEYS,
      goTrueUrl: 'http://localhost:9999',
      goTrueAdminToken: DB.GOTRUE_ADMIN_TOKEN,
      captchaCost: 1000,
      captchaMaxCounter: 5000,
      authMinResponseMs: 400,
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

  it('refuses a short auth secret', () => {
    expect(() => loadConfig({ ...DB, AUTH_SECRET: 'too-short' })).toThrow(/AUTH_SECRET/);
  });

  it('names missing settings without printing values', () => {
    expect(() => loadConfig({ API_PORT: 'x' })).toThrow(
      'API settings missing or invalid: API_PORT, DATABASE_URL, AUTH_SECRET, MFA_KEYS, GOTRUE_ADMIN_TOKEN',
    );
  });
});
