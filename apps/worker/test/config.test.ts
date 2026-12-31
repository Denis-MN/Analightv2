// Worker settings (P0-10a, security/21 Q3): each login for its own purpose.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const url = (user: string): string => `postgres://${user}:x@localhost:5432/labflow`;
const GOOD = {
  DATABASE_URL: url('labflow_app'),
  JOBS_DATABASE_URL: url('labflow_jobs'),
  OUTBOX_SECRET: 'worker-test-outbox-secret-not-for-real',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  SMTP_FROM: 'no-reply@example.test',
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
  ERASE_ACCESS_KEY: 'synthetic-erase',
  ERASE_SECRET_KEY: 'synthetic-erase-secret',
  REPORTS_ACCESS_KEY: 'synthetic-reports',
  REPORTS_SECRET_KEY: 'synthetic-reports-secret',
  REPORT_CHECK_KEY: 'worker-test-check-key-not-for-real',
  WEB_ORIGINS: 'https://app.example.test,https://other.example.test',
};
const MAIL = { SMTP_HOST: 'mail.example.test', SMTP_PORT: '587' };
const STAGING = {
  ...GOOD,
  ...STORAGE,
  ...MAIL,
  SMTP_USER: 'synthetic',
  SMTP_PASSWORD: 'synthetic-mail-login',
  LABFLOW_ENV: 'staging',
};

describe('loadConfig', () => {
  it('reads both logins', () => {
    expect(loadConfig(GOOD)).toEqual({
      databaseUrl: GOOD.DATABASE_URL,
      jobsDatabaseUrl: GOOD.JOBS_DATABASE_URL,
      outboxSecret: GOOD.OUTBOX_SECRET,
      mail: { host: 'localhost', port: 1025, from: 'no-reply@example.test', login: null },
      anchorStorage: null,
      sweepStorage: null,
      eraseStorage: null,
      reports: null,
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
    expect(() => loadConfig({})).toThrow(/DATABASE_URL, JOBS_DATABASE_URL, OUTBOX_SECRET/);
  });

  it('never holds the API secret on a server (SEC-C-45)', () => {
    const env = { AUTH_SECRET: 'worker-test-auth-secret-not-for-real' };
    expect(() => loadConfig({ ...STAGING, ...env })).toThrow('must not hold AUTH_SECRET');
    expect(() => loadConfig({ ...GOOD, ...env })).not.toThrow();
  });

  it('needs a mail login on a server, and a mail catcher on a laptop', () => {
    expect(loadConfig(STAGING).mail).toEqual({
      host: 'mail.example.test',
      port: 587,
      from: 'no-reply@example.test',
      login: { user: 'synthetic', password: 'synthetic-mail-login' },
    });
    expect(() => loadConfig({ ...STAGING, SMTP_PASSWORD: '' })).toThrow(/SMTP_PASSWORD/);
    expect(() => loadConfig({ ...GOOD, ...MAIL })).toThrow(/SMTP_HOST/);
    expect(() => loadConfig({ ...GOOD, SMTP_FROM: 'A <a@example.test>' })).toThrow(/SMTP_FROM/);
  });

  it('needs anchors and the sweep everywhere but a laptop (SEC-C-22, SEC-C-36)', () => {
    expect(loadConfig(STAGING)).toMatchObject({
      anchorStorage: { bucket: 'synthetic-anchors', accessKey: 'synthetic-anchor' },
      sweepStorage: { bucket: 'synthetic-files', accessKey: 'synthetic-sweep' },
      eraseStorage: { bucket: 'synthetic-files', accessKey: 'synthetic-erase' },
    });
    expect(() => loadConfig({ ...STAGING, ANCHOR_ENDPOINT: undefined })).toThrow(/ANCHOR_ENDPOINT/);
    expect(() => loadConfig({ ...STAGING, SWEEP_SECRET_KEY: undefined })).toThrow(
      /SWEEP_SECRET_KEY/,
    );
  });

  it('needs a key of its own for report PDFs, and one for the code in their QR', () => {
    expect(loadConfig(STAGING).reports).toEqual({
      storage: {
        endpoint: STORAGE.S3_ENDPOINT,
        region: STORAGE.S3_REGION,
        bucket: STORAGE.S3_BUCKET,
        accessKey: STORAGE.REPORTS_ACCESS_KEY,
        secretKey: STORAGE.REPORTS_SECRET_KEY,
      },
      checkKey: STORAGE.REPORT_CHECK_KEY,
      webUrl: 'https://app.example.test',
    });
    for (const name of ['REPORTS_ACCESS_KEY', 'REPORT_CHECK_KEY', 'WEB_ORIGINS']) {
      expect(() => loadConfig({ ...STAGING, [name]: undefined })).toThrow(name);
    }
    expect(() => loadConfig({ ...STAGING, WEB_ORIGINS: 'http://app.example.test' })).toThrow(
      /WEB_ORIGINS/,
    );
    for (const key of [STORAGE.SWEEP_ACCESS_KEY, STORAGE.ERASE_ACCESS_KEY]) {
      expect(() => loadConfig({ ...STAGING, REPORTS_ACCESS_KEY: key })).toThrow('storage key');
    }
    expect(() => loadConfig({ ...STAGING, REPORT_CHECK_KEY: GOOD.OUTBOX_SECRET })).toThrow(
      'value of its own',
    );
  });

  it("makes reports on a laptop with the laptop's one storage key", () => {
    const laptop = {
      S3_ENDPOINT: 'http://localhost:9000',
      S3_REGION: 'ke-local-1',
      S3_BUCKET: 'labflow-local',
      S3_ACCESS_KEY: 'labflow-local',
      S3_SECRET_KEY: 'synthetic-local-key',
      REPORT_CHECK_KEY: STORAGE.REPORT_CHECK_KEY,
    };
    expect(loadConfig({ ...GOOD, ...laptop }).reports).toMatchObject({
      storage: { accessKey: 'labflow-local' },
      webUrl: 'http://localhost:5173',
    });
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
    // The key that deletes for good does nothing else (SEC-C-78).
    for (const key of [STORAGE.SWEEP_ACCESS_KEY, STORAGE.ANCHOR_ACCESS_KEY]) {
      expect(() => loadConfig({ ...STAGING, ERASE_ACCESS_KEY: key })).toThrow('its own key');
    }
  });
});
