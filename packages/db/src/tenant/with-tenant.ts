// withTenant(ctx, fn): the only way application code reaches the database
// (P0-03, REQ-TEN-03, doc 05 section 2.4).
//
// Each call is one transaction on one pooled connection. The tenant, user and
// request ids are set with set_config(..., true), so they last for that
// transaction only and are gone before the connection returns to the pool.
// RLS policies read them through app.current_tenant_id(). With nothing set,
// every tenant table returns no rows and rejects every insert.
import type { Pool, PoolClient } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { createPool, type PoolOptions } from '../client/pool.js';

export interface TenantContext {
  /** From the URL path only, after the membership check (doc 05 section 2.1). */
  readonly tenantId: string;
  readonly userId: string;
  readonly requestId: string;
}

export type TenantDb = NodePgDatabase;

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

const SET_CONTEXT = `SELECT
  set_config('app.tenant_id', $1, true),
  set_config('app.user_id', $2, true),
  set_config('app.request_id', $3, true)`;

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
  const client: PoolClient = await pool.connect();
  let destroy = false;
  try {
    await client.query('BEGIN');
    await client.query(SET_CONTEXT, [ctx.tenantId, ctx.userId, ctx.requestId]);
    let result: T;
    try {
      result = await fn(drizzle(client));
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {
        destroy = true;
      });
      throw error;
    }
    const check = await client.query<{ leftover: boolean }>(LEFTOVER_CONTEXT);
    if (check.rows[0]?.leftover !== false) {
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
  close(): Promise<void>;
}

/** Called once at API or worker start-up with DATABASE_URL (labflow_app). */
export function createDatabase(options: PoolOptions): Database {
  const pool = createPool(options);
  return {
    withTenant: (ctx, fn) => runInTenant(pool, ctx, fn),
    close: () => pool.end(),
  };
}
