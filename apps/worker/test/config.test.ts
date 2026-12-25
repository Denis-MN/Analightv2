// Worker settings (P0-10a, security/21 Q3): each login for its own purpose.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const url = (user: string): string => `postgres://${user}:x@localhost:5432/labflow`;
const GOOD = {
  DATABASE_URL: url('labflow_app'),
  JOBS_DATABASE_URL: url('labflow_jobs'),
  AUTH_SECRET: 'worker-test-auth-secret-not-for-real',
  LABFLOW_ENV: 'local',
};
const STORAGE = {
  ANCHOR_ENDPOINT: 'https://anchors.example.test',
  ANCHOR_REGION: 'ke-test-2',
  ANCHOR_BUCKET: 'synthetic-anchors',
  ANCHOR_ACCESS_KEY: 'synthetic-anchor',
  ANCHOR_SECRET_KEY: 'synthetic-anchor-secret',
  S3_ENDPOINT: 'https://files.example.test',
  S3_REGION: 'ke-test-1',
  S3_BUCKET: 'synthetic-files',
  SWEEP_ACCESS_KEY: 'synthetic-sweep',
  SWEEP_SECRET_KEY: 'synthetic-sweep-secret',
};
const STAGING = { ...GOOD, ...STORAGE, LABFLOW_ENV: 'staging' };

describe('loadConfig', () => {
  it('reads both logins', () => {
    expect(loadConfig(GOOD)).toEqual({
      databaseUrl: GOOD.DATABASE_URL,
      jobsDatabaseUrl: GOOD.JOBS_DATABASE_URL,
      authSecret: GOOD.AUTH_SECRET,
      anchorStorage: null,
      sweepStorage: null,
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

  it('needs anchors and the sweep everywhere but a laptop (SEC-C-22, SEC-C-36)', () => {
    expect(loadConfig(STAGING)).toMatchObject({
      anchorStorage: { bucket: 'synthetic-anchors', accessKey: 'synthetic-anchor' },
      sweepStorage: { bucket: 'synthetic-files', accessKey: 'synthetic-sweep' },
    });
    expect(() => loadConfig({ ...GOOD, LABFLOW_ENV: 'staging' })).toThrow(/ANCHOR_ENDPOINT/);
    expect(() => loadConfig({ ...STAGING, SWEEP_SECRET_KEY: undefined })).toThrow(
      /SWEEP_SECRET_KEY/,
    );
  });

  it('refuses half of the settings, even on a laptop', () => {
    expect(() => loadConfig({ ...GOOD, SWEEP_ACCESS_KEY: 'synthetic' })).toThrow(/ANCHOR_BUCKET/);
  });

  it('refuses plain http, and one key or bucket for both jobs', () => {
    expect(() =>
      loadConfig({ ...STAGING, ANCHOR_ENDPOINT: 'http://anchors.example.test' }),
    ).toThrow(/ANCHOR_ENDPOINT/);
    for (const same of [
      { ANCHOR_ACCESS_KEY: STORAGE.SWEEP_ACCESS_KEY },
      { ANCHOR_BUCKET: STORAGE.S3_BUCKET },
    ]) {
      expect(() => loadConfig({ ...STAGING, ...same })).toThrow('their own bucket and key');
    }
  });
});
