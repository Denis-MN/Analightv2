// The raw connection pool (P0-03). Only packages/db/src/client and
// packages/db/src/tenant may import this (lint rule, NFR-07). Application code
// gets a database handle from withTenant() and nowhere else (doc 05 section 2.4).
import pg from 'pg';
import { assertVerifiedTls } from './tls.js';

export interface PoolOptions {
  connectionString: string;
  max?: number;
  applicationName?: string;
}

export function createPool(options: PoolOptions): pg.Pool {
  assertVerifiedTls(options.connectionString);
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'labflow',
  });
  // An idle connection that drops (a database restart) emits this, and with no
  // listener it would end the process. The pool has already removed the
  // connection, and the next query opens a new one or fails by itself.
  pool.on('error', () => undefined);
  return pool;
}
