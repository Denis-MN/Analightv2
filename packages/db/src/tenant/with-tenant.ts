// withTenant(ctx, fn): the only way application code reaches the database
// (P0-03, P0-04, REQ-TEN-03, doc 05 section 2.4).
//
// Each call is one transaction on one pooled connection. The tenant, user and
// request ids are set with set_config(..., true), so they last for that
// transaction only. RLS policies read them through app.current_tenant_id().
// With nothing set, every tenant table returns no rows and rejects every insert.
//
// Guards (security/11):
//   * SEC-C-09: just before COMMIT the settings are read back. If code in the
//     callback changed them, the transaction is rolled back, the connection is
//     destroyed, and nothing the callback read is returned.
//   * SEC-C-12: the callback gets a Drizzle transaction handle, so a nested
//     db.transaction() becomes a savepoint and can't commit early.
//   * After COMMIT, a connection that still carries any context (a session
//     level SET) is destroyed instead of going back to the pool.
import type { Pool, PoolClient } from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { verifyLogin } from '../client/login.js';
import { createPool, type PoolOptions } from '../client/pool.js';
import { runInIdentity, type IdentityStore } from '../identity/with-identity.js';

export interface TenantContext {
  /** From the URL path only, after the membership check (doc 05 section 2.1). */
  readonly tenantId: string;
  readonly userId: string;
  readonly requestId: string;
}

/** A Drizzle transaction handle. Nested transaction() calls become savepoints. */
export type TenantDb = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

export class TenantContextError extends Error {
  override readonly name = 'TenantContextError';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function assertTenantContext(ctx: TenantContext): void {
  if (!UUID.test(ctx.tenantId)) throw new TenantContextError('tenantId must be a UUID');
  if (!UUID.test(ctx.userId)) throw new TenantContextError('userId must be a UUID');
  if (!REQUEST_ID.test(ctx.requestId)) {
    throw new TenantContextError('requestId must be 1 to 128 safe characters');
  }
}

// After COMMIT the transaction-local values are gone. If a value is still
// there, something ran a session-level SET. That connection is destroyed
// instead of going back to the pool, so the value can't reach another request.
const LEFTOVER_CONTEXT = `SELECT
  coalesce(current_setting('app.tenant_id', true), '') <> ''
  OR coalesce(current_setting('app.user_id', true), '') <> ''
  OR coalesce(current_setting('app.request_id', true), '') <> '' AS leftover`;

export async function runInTenant<T>(
  pool: Pool,
  ctx: TenantContext,
  fn: (db: TenantDb) => Promise<T>,
): Promise<T> {
  assertTenantContext(ctx);
  return runInLab(pool, ctx, fn);
}

/** A background job in one lab: no user, and the job id as the request id (P0-10a). */
export async function runInLabJob<T>(
  pool: Pool,
  job: { readonly tenantId: string; readonly jobId: string },
  fn: (db: TenantDb) => Promise<T>,
): Promise<T> {
  if (!UUID.test(job.tenantId)) throw new TenantContextError('tenantId must be a UUID');
  if (!UUID.test(job.jobId)) throw new TenantContextError('jobId must be a UUID');
  return runInLab(pool, { tenantId: job.tenantId, userId: '', requestId: `job:${job.jobId}` }, fn);
}

/**
 * A page that anyone with a link can use, in the lab the link names (P1-13e). No user, and
 * the lab comes from identity.provider_invoice_link, never from the request.
 */
async function runForVisitor<T>(
  pool: Pool,
  at: { readonly tenantId: string; readonly requestId: string },
  fn: (db: TenantDb) => Promise<T>,
): Promise<T> {
  if (!UUID.test(at.tenantId)) throw new TenantContextError('tenantId must be a UUID');
  if (!REQUEST_ID.test(at.requestId)) {
    throw new TenantContextError('requestId must be 1 to 128 safe characters');
  }
  return runInLab(pool, { ...at, userId: '' }, fn);
}

/** Callers have checked ctx. An empty userId means no user. */
async function runInLab<T>(
  pool: Pool,
  ctx: TenantContext,
  fn: (db: TenantDb) => Promise<T>,
): Promise<T> {
  const client: PoolClient = await pool.connect();
  let destroy = false;
  try {
    const result = await drizzle(client).transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true),
                   set_config('app.user_id', ${ctx.userId}, true),
                   set_config('app.request_id', ${ctx.requestId}, true)`,
      );
      const value = await fn(tx);
      // SEC-C-09: the context must be exactly what we set, right up to COMMIT.
      const check = await tx.execute<{ same: boolean }>(
        sql`SELECT coalesce(current_setting('app.tenant_id', true), '') = ${ctx.tenantId}
               AND coalesce(current_setting('app.user_id', true), '') = ${ctx.userId}
               AND coalesce(current_setting('app.request_id', true), '') = ${ctx.requestId}
               AS same`,
      );
      if (check.rows[0]?.same !== true) {
        destroy = true;
        throw new TenantContextError('Tenant context changed inside withTenant');
      }
      return value;
    });
    const after = await client.query<{ leftover: boolean }>(LEFTOVER_CONTEXT);
    if (after.rows[0]?.leftover !== false) {
      destroy = true;
      throw new TenantContextError('Tenant context outlived its transaction');
    }
    return result;
  } catch (error) {
    destroy = destroy || !(error instanceof Error) || isConnectionError(error);
    throw error;
  } finally {
    client.release(destroy);
  }
}

function isConnectionError(error: Error): boolean {
  return /Connection terminated|ECONNRESET|server closed the connection/i.test(error.message);
}

export interface Database {
  withTenant<T>(ctx: TenantContext, fn: (db: TenantDb) => Promise<T>): Promise<T>;
  /** Nobody is signed in. Only for the provider invoice link (P1-13e, security/50). */
  withVisitor<T>(
    at: { readonly tenantId: string; readonly requestId: string },
    fn: (db: TenantDb) => Promise<T>,
  ): Promise<T>;
  /** User-level identity data, through definer functions only (P0-07, architecture/21). */
  withIdentity<T>(requestId: string, fn: (store: IdentityStore) => Promise<T>): Promise<T>;
  /** Start-up check: throws unless the database says this is the right role (SEC-C-46). */
  verifyLogin(): Promise<void>;
  close(): Promise<void>;
}

/** Called once at API or worker start-up with DATABASE_URL (labflow_app). */
export function createDatabase(options: PoolOptions): Database {
  const pool = createPool(options);
  return {
    withTenant: (ctx, fn) => runInTenant(pool, ctx, fn),
    withVisitor: (at, fn) => runForVisitor(pool, at, fn),
    withIdentity: (requestId, fn) => runInIdentity(pool, requestId, fn),
    verifyLogin: () => verifyLogin(pool, 'app'),
    close: () => pool.end(),
  };
}
