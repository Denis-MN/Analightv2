// Worker settings from the environment (P0-10a). A bad value stops the worker
// before it opens a connection. Two logins, each for one purpose (security/21
// Q3): labflow_jobs for the queue, labflow_app for work inside a lab.
import { isStorageEndpoint, type S3Options } from '@labflow/storage';
import { z } from 'zod';
import { isPlainAddress, type MailConfig } from './smtp.js';

export interface WorkerConfig {
  /** labflow_app. Lab work, through withLabJob(). */
  readonly databaseUrl: string;
  /** labflow_jobs. The queue and the listed jobs functions. */
  readonly jobsDatabaseUrl: string;
  /** Opens the emails the API sealed. Not the API's own secret (SEC-C-45). */
  readonly outboxSecret: string;
  readonly mail: MailConfig;
  /** Where the nightly anchors go: another bucket, write once (P0-10b, SEC-C-22). */
  readonly anchorStorage: S3Options | null;
  /** The files bucket, with the sweep's own key: list and delete only (SEC-C-36). */
  readonly sweepStorage: S3Options | null;
  /** The same bucket, with a key that erases request forms and nothing else (SEC-C-78). */
  readonly eraseStorage: S3Options | null;
  /** Report PDFs (P1-11b). null: a laptop without file storage. */
  readonly reports: ReportConfig | null;
}

export interface ReportConfig {
  /** The files bucket: read signatures and logos, write reports, and nothing else. */
  readonly storage: S3Options;
  /** Makes the code in the QR. The API holds it too, to copy the link (security/49). */
  readonly checkKey: string;
  /** Where people open the check page. */
  readonly webUrl: string;
}

function userOf(value: string): string {
  return URL.canParse(value) ? decodeURIComponent(new URL(value).username) : '';
}

// A pooler may add a suffix, such as labflow_jobs.project.
const isAppLogin = (v: string) => /^labflow_app\b/i.test(userOf(v));
const isJobsLogin = (v: string) => /^labflow_jobs\b/i.test(userOf(v));

const Env = z.object({
  DATABASE_URL: z.string().refine(isAppLogin),
  JOBS_DATABASE_URL: z.string().refine(isJobsLogin),
  OUTBOX_SECRET: z.string().min(32),
  LABFLOW_ENV: z.string().min(1),
});

const REGION = z.string().regex(/^[a-z0-9-]{1,40}$/);
const BUCKET = z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
const StorageEnv = z.object({
  ANCHOR_ENDPOINT: z.string().refine(isStorageEndpoint),
  ANCHOR_REGION: REGION,
  ANCHOR_BUCKET: BUCKET,
  ANCHOR_ACCESS_KEY: z.string().min(1),
  ANCHOR_SECRET_KEY: z.string().min(16),
  S3_ENDPOINT: z.string().refine(isStorageEndpoint),
  S3_REGION: REGION,
  S3_BUCKET: BUCKET,
  SWEEP_ACCESS_KEY: z.string().min(1),
  SWEEP_SECRET_KEY: z.string().min(16),
  ERASE_ACCESS_KEY: z.string().min(1),
  ERASE_SECRET_KEY: z.string().min(16),
});
const OWN_SETTINGS = Object.keys(StorageEnv.shape).filter((name) => !name.startsWith('S3_'));

const isWebUrl = (value: string): boolean => {
  if (!URL.canParse(value)) return false;
  const { origin, protocol, hostname } = new URL(value);
  return origin === value && (protocol === 'https:' || hostname === 'localhost');
};
const ReportEnv = z.object({
  S3_ENDPOINT: z.string().refine(isStorageEndpoint),
  S3_REGION: REGION,
  S3_BUCKET: BUCKET,
  REPORTS_ACCESS_KEY: z.string().min(1),
  REPORTS_SECRET_KEY: z.string().min(16),
  REPORT_CHECK_KEY: z.string().min(32),
  // The same list the API has. The first one is where links go.
  WEB_ORIGINS: z
    .string()
    .transform((v) => (v.split(',')[0] ?? '').trim())
    .refine(isWebUrl),
});

const fail = (issues: readonly { path: PropertyKey[] }[]): never => {
  const names = [...new Set(issues.map((i) => i.path.join('.')))];
  throw new Error(`Worker settings missing or invalid: ${names.join(', ')}`);
};

const MailEnv = z.object({
  SMTP_HOST: z.string().regex(/^[A-Za-z0-9.-]{1,253}$/),
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535),
  SMTP_FROM: z.string().refine(isPlainAddress),
});
const MailLogin = z.object({ SMTP_USER: z.string().min(1), SMTP_PASSWORD: z.string().min(1) });

/**
 * A laptop talks only to a mail catcher on itself, so it can't email a real
 * person. Everywhere else needs a login, and smtp.ts then insists on TLS.
 */
function loadMail(env: Readonly<Record<string, string | undefined>>, local: boolean): MailConfig {
  const parsed = MailEnv.safeParse(env);
  if (!parsed.success) return fail(parsed.error.issues);
  const { SMTP_HOST: host, SMTP_PORT: port, SMTP_FROM: from } = parsed.data;
  if (local) {
    if (host !== 'localhost' && host !== '127.0.0.1') return fail([{ path: ['SMTP_HOST'] }]);
    return { host, port, from, login: null };
  }
  const login = MailLogin.safeParse(env);
  if (!login.success) return fail(login.error.issues);
  return {
    host,
    port,
    from,
    login: { user: login.data.SMTP_USER, password: login.data.SMTP_PASSWORD },
  };
}

/** Only a laptop may run without anchors, the sweep and erasing, and then without all three. */
function loadStorage(
  env: Readonly<Record<string, string | undefined>>,
  local: boolean,
): Pick<WorkerConfig, 'anchorStorage' | 'sweepStorage' | 'eraseStorage'> {
  if (local && OWN_SETTINGS.every((name) => !env[name])) {
    return { anchorStorage: null, sweepStorage: null, eraseStorage: null };
  }
  const parsed = StorageEnv.safeParse(env);
  if (!parsed.success) return fail(parsed.error.issues);
  const e = parsed.data;
  // One key for both could delete anchors, or write files.
  if (e.ANCHOR_ACCESS_KEY === e.SWEEP_ACCESS_KEY || e.ANCHOR_BUCKET === e.S3_BUCKET) {
    throw new Error('Worker settings invalid: anchors need their own bucket and key');
  }
  // Only this one can delete for good, so it does nothing else.
  if ([e.ANCHOR_ACCESS_KEY, e.SWEEP_ACCESS_KEY].includes(e.ERASE_ACCESS_KEY)) {
    throw new Error('Worker settings invalid: erasing needs its own key');
  }
  return {
    anchorStorage: {
      endpoint: e.ANCHOR_ENDPOINT,
      region: e.ANCHOR_REGION,
      bucket: e.ANCHOR_BUCKET,
      accessKey: e.ANCHOR_ACCESS_KEY,
      secretKey: e.ANCHOR_SECRET_KEY,
    },
    sweepStorage: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKey: e.SWEEP_ACCESS_KEY,
      secretKey: e.SWEEP_SECRET_KEY,
    },
    eraseStorage: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKey: e.ERASE_ACCESS_KEY,
      secretKey: e.ERASE_SECRET_KEY,
    },
  };
}

/**
 * A laptop has one storage key for everything, and may have none. A server needs one
 * that only makes reports: it can't read a report, a request form or a certificate.
 */
function loadReports(
  env: Readonly<Record<string, string | undefined>>,
  local: boolean,
): ReportConfig | null {
  if (local && !env['S3_ACCESS_KEY']) return null;
  const parsed = ReportEnv.safeParse(
    local
      ? {
          WEB_ORIGINS: 'http://localhost:5173',
          ...env,
          REPORTS_ACCESS_KEY: env['S3_ACCESS_KEY'],
          REPORTS_SECRET_KEY: env['S3_SECRET_KEY'],
        }
      : env,
  );
  if (!parsed.success) return fail(parsed.error.issues);
  const e = parsed.data;
  if (
    [env['ANCHOR_ACCESS_KEY'], env['SWEEP_ACCESS_KEY'], env['ERASE_ACCESS_KEY']].includes(
      e.REPORTS_ACCESS_KEY,
    )
  ) {
    // prettier-ignore
    throw new Error('Worker settings invalid: reports need their own storage key');
  }
  if (e.REPORT_CHECK_KEY === env['OUTBOX_SECRET']) {
    throw new Error('Worker settings invalid: REPORT_CHECK_KEY needs a value of its own');
  }
  return {
    storage: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKey: e.REPORTS_ACCESS_KEY,
      secretKey: e.REPORTS_SECRET_KEY,
    },
    checkKey: e.REPORT_CHECK_KEY,
    webUrl: e.WEB_ORIGINS,
  };
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): WorkerConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) return fail(parsed.error.issues);
  const local = parsed.data.LABFLOW_ENV === 'local';
  // pnpm dev shares one set of settings. A server must not (SEC-C-45).
  if (!local && env['AUTH_SECRET']) {
    throw new Error('Worker settings invalid: the worker must not hold AUTH_SECRET');
  }
  return {
    databaseUrl: parsed.data.DATABASE_URL,
    jobsDatabaseUrl: parsed.data.JOBS_DATABASE_URL,
    outboxSecret: parsed.data.OUTBOX_SECRET,
    mail: loadMail(env, local),
    ...loadStorage(env, local),
    reports: loadReports(env, local),
  };
}
