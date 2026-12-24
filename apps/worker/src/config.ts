// Worker settings from the environment (P0-10a). A bad value stops the worker
// before it opens a connection. Two logins, each for one purpose (security/21
// Q3): labflow_jobs for the queue, labflow_app for work inside a lab.
import { z } from 'zod';

export interface WorkerConfig {
  /** labflow_app. Lab work, through withLabJob(). */
  readonly databaseUrl: string;
  /** labflow_jobs. The queue and the listed jobs functions. */
  readonly jobsDatabaseUrl: string;
  /** The same root secret as the API. Only the outbox key is derived from it here. */
  readonly authSecret: string;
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
});

export function loadConfig(env: Readonly<Record<string, string | undefined>>): WorkerConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))];
    throw new Error(`Worker settings missing or invalid: ${names.join(', ')}`);
  }
  return {
    databaseUrl: parsed.data.DATABASE_URL,
    jobsDatabaseUrl: parsed.data.JOBS_DATABASE_URL,
    authSecret: parsed.data.AUTH_SECRET,
  };
}
