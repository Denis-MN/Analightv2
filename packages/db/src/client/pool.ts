// The raw connection pool (P0-03). Only packages/db/src/client and
// packages/db/src/tenant may import this (lint rule, NFR-07). Application code
// gets a database handle from withTenant() and nowhere else (doc 05 section 2.4).
import pg from 'pg';

export interface PoolOptions {
  connectionString: string;
  max?: number;
  applicationName?: string;
}

export function createPool(options: PoolOptions): pg.Pool {
  return new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'labflow',
  });
}
