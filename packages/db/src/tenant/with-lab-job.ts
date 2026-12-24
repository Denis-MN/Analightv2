// withLabJob(job, fn): one lab's context for a background job (P0-10a,
// REQ-TEN-06, architecture/23 section 3, security/21 Q6).
//
// Same transaction and guards as withTenant(). Two differences: no user is set,
// so the audit log records "system", and the request id is job:<job id>, so
// every audit event a job causes names that job. No lab, no job: a missing or
// malformed lab id throws before any connection is taken.
import { verifyLogin } from '../client/login.js';
import { createPool, type PoolOptions } from '../client/pool.js';
import { runInLabJob, type TenantDb } from './with-tenant.js';

export interface LabJob {
  readonly tenantId: string;
  readonly jobId: string;
}

export interface WorkerDatabase {
  withLabJob<T>(job: LabJob, fn: (db: TenantDb) => Promise<T>): Promise<T>;
  /** Start-up check: throws unless the database says this is the right role (SEC-C-46). */
  verifyLogin(): Promise<void>;
  close(): Promise<void>;
}

/** Called once at worker start-up with DATABASE_URL (labflow_app). */
export function createWorkerDatabase(options: PoolOptions): WorkerDatabase {
  const pool = createPool(options);
  return {
    withLabJob: (job, fn) => runInLabJob(pool, job, fn),
    verifyLogin: () => verifyLogin(pool, 'app'),
    close: () => pool.end(),
  };
}
