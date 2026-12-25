// The worker's queue connection, as labflow_jobs (P0-10a, architecture/23,
// security/21 Q3). That role reaches the pgboss tables and the listed jobs
// functions, and nothing in app, audit or identity.
//
// pg-boss runs its statements through executeSql(), so there is one pool and
// one place that holds the login. Exported from @labflow/db/worker only.
import type { PoolClient } from 'pg';
import { verifyLogin } from './login.js';
import { createPool, type PoolOptions } from './pool.js';
import type { Outcome } from '../outbox/store.js';

/** What pg-boss needs from a connection. */
export interface SqlRunner {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface JobPointer {
  readonly outboxId: string;
  /** null for a platform job. */
  readonly tenantId: string | null;
  readonly topic: string;
}

export interface IdentityEmailRow {
  readonly sealed: string | null;
  readonly finished: boolean;
  readonly expired: boolean;
}

export interface QueueConnection extends SqlRunner {
  /**
   * Takes up to 100 pointers and hands them to fn with the same transaction.
   * If fn fails, the pointers stay. Returns how many were taken.
   */
  relay(fn: (pointers: readonly JobPointer[], tx: SqlRunner) => Promise<void>): Promise<number>;
  /**
   * Locks one identity email, runs fn, and finishes the row with fn's outcome in
   * the same transaction. null from fn: leave the row alone.
   */
  settleIdentityEmail(
    id: string,
    fn: (row: IdentityEmailRow | null) => Promise<Outcome | null>,
  ): Promise<void>;
  /** Start-up check: throws unless the database says this is the right role (SEC-C-46). */
  verifyLogin(): Promise<void>;
  close(): Promise<void>;
}

const runner = (client: PoolClient): SqlRunner => ({
  executeSql: (text, values) => client.query<Record<string, unknown>>(text, values),
});

export function createQueueConnection(options: PoolOptions): QueueConnection {
  const pool = createPool(options);

  const transaction = async <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    let destroy = false;
    try {
      await client.query('BEGIN');
      const value = await fn(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        destroy = true;
      }
      throw error;
    } finally {
      client.release(destroy);
    }
  };

  return {
    executeSql: (text, values) => pool.query<Record<string, unknown>>(text, values),

    relay: (fn) =>
      transaction(async (client) => {
        const taken = await client.query<{
          outbox_id: string;
          tenant_id: string | null;
          topic: string;
        }>('SELECT outbox_id, tenant_id, topic FROM jobs.take_pending()');
        if (taken.rows.length > 0) {
          await fn(
            taken.rows.map((r) => ({
              outboxId: r.outbox_id,
              tenantId: r.tenant_id,
              topic: r.topic,
            })),
            runner(client),
          );
        }
        return taken.rows.length;
      }),

    settleIdentityEmail: (id, fn) =>
      transaction(async (client) => {
        const found = await client.query<IdentityEmailRow>(
          'SELECT sealed, finished, expired FROM jobs.identity_email_lock($1)',
          [id],
        );
        const outcome = await fn(found.rows[0] ?? null);
        if (outcome !== null) {
          await client.query('SELECT jobs.identity_email_finish($1, $2)', [id, outcome]);
        }
      }),

    verifyLogin: () => verifyLogin(pool, 'jobs'),

    close: () => pool.end(),
  };
}
