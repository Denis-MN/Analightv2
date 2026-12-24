// Worker settings (P0-10a, security/21 Q3): each login for its own purpose.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const url = (user: string): string => `postgres://${user}:x@localhost:5432/labflow`;
const GOOD = {
  DATABASE_URL: url('labflow_app'),
  JOBS_DATABASE_URL: url('labflow_jobs'),
  AUTH_SECRET: 'worker-test-auth-secret-not-for-real',
};

describe('loadConfig', () => {
  it('reads both logins', () => {
    expect(loadConfig(GOOD)).toEqual({
      databaseUrl: GOOD.DATABASE_URL,
      jobsDatabaseUrl: GOOD.JOBS_DATABASE_URL,
      authSecret: GOOD.AUTH_SECRET,
    });
  });

  it('accepts a pooler suffix', () => {
    expect(() => loadConfig({ ...GOOD, DATABASE_URL: url('labflow_app.staging') })).not.toThrow();
  });

  it.each([
    ['DATABASE_URL', 'labflow_jobs'],
    ['DATABASE_URL', 'labflow_owner'],
    ['DATABASE_URL', 'labflow_application'],
    ['JOBS_DATABASE_URL', 'labflow_app'],
    ['JOBS_DATABASE_URL', 'labflow_owner'],
    ['JOBS_DATABASE_URL', 'postgres'],
  ])('refuses %s as %s, naming the setting and not its value', (name, user) => {
    expect(() => loadConfig({ ...GOOD, [name]: url(user) })).toThrow(
      new Error(`Worker settings missing or invalid: ${name}`),
    );
  });

  it('refuses a missing setting', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL, JOBS_DATABASE_URL, AUTH_SECRET/);
  });
});
