// API settings (P0-06, SEC-B-10: exact https origins).
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const DB = { DATABASE_URL: 'postgres://labflow_app:x@localhost:5432/labflow' };

describe('loadConfig', () => {
  it('uses local defaults', () => {
    expect(loadConfig(DB)).toEqual({
      host: '127.0.0.1',
      port: 3000,
      databaseUrl: DB.DATABASE_URL,
      webOrigins: ['http://localhost:5173'],
      logLevel: 'info',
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

  it('names missing settings without printing values', () => {
    expect(() => loadConfig({ API_PORT: 'x' })).toThrow(
      'API settings missing or invalid: API_PORT, DATABASE_URL',
    );
  });
});
