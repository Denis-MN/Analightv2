// Worker settings from the environment (P0-10a). A bad value stops the worker
// before it opens a connection. Two logins, each for one purpose (security/21
// Q3): labflow_jobs for the queue, labflow_app for work inside a lab.
import { isStorageEndpoint, type S3Options } from '@labflow/storage';
import { z } from 'zod';

export interface WorkerConfig {
  /** labflow_app. Lab work, through withLabJob(). */
  readonly databaseUrl: string;
  /** labflow_jobs. The queue and the listed jobs functions. */
  readonly jobsDatabaseUrl: string;
  /** The same root secret as the API. Only the outbox key is derived from it here. */
  readonly authSecret: string;
  /** Where the nightly anchors go: another bucket, write once (P0-10b, SEC-C-22). */
  readonly anchorStorage: S3Options | null;
  /** The files bucket, with the sweep's own key: list and delete only (SEC-C-36). */
  readonly sweepStorage: S3Options | null;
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
  AUTH_SECRET: z.string().min(32),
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
});
const OWN_SETTINGS = Object.keys(StorageEnv.shape).filter((name) => !name.startsWith('S3_'));

const fail = (issues: readonly { path: PropertyKey[] }[]): never => {
  const names = [...new Set(issues.map((i) => i.path.join('.')))];
  throw new Error(`Worker settings missing or invalid: ${names.join(', ')}`);
};

/** Only a laptop may run without anchors and the sweep, and then without both. */
function loadStorage(
  env: Readonly<Record<string, string | undefined>>,
  local: boolean,
): Pick<WorkerConfig, 'anchorStorage' | 'sweepStorage'> {
  if (local && OWN_SETTINGS.every((name) => !env[name])) {
    return { anchorStorage: null, sweepStorage: null };
  }
  const parsed = StorageEnv.safeParse(env);
  if (!parsed.success) return fail(parsed.error.issues);
  const e = parsed.data;
  // One key for both could delete anchors, or write files.
  if (e.ANCHOR_ACCESS_KEY === e.SWEEP_ACCESS_KEY || e.ANCHOR_BUCKET === e.S3_BUCKET) {
    throw new Error('Worker settings invalid: anchors need their own bucket and key');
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
  };
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): WorkerConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) return fail(parsed.error.issues);
  return {
    databaseUrl: parsed.data.DATABASE_URL,
    jobsDatabaseUrl: parsed.data.JOBS_DATABASE_URL,
    authSecret: parsed.data.AUTH_SECRET,
    ...loadStorage(env, parsed.data.LABFLOW_ENV === 'local'),
  };
}
