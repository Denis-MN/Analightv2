// Roles and database set-up (P0-03, SEC-C-05, CTL-02, REQ-NFR-06).
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, ownerUrl } from './helpers.js';

let owner: pg.Client;
beforeAll(async () => {
  owner = await connect(ownerUrl());
});
afterAll(async () => {
  await owner.end();
});

describe('provisioning', () => {
  it('marks the test database as local (SEC-C-04)', async () => {
    const r = await owner.query<{ v: string }>(
      "SELECT current_setting('labflow.environment', true) AS v",
    );
    expect(r.rows[0]?.v).toBe('local');
  });

  it('gives the schemas the right owners', async () => {
    const r = await owner.query<{ schema: string; owner: string }>(
      `SELECT nspname AS schema, pg_get_userbyid(nspowner) AS owner FROM pg_namespace
        WHERE nspname IN ('app', 'audit', 'platform', 'auth', 'identity', 'jobs', 'pgboss') ORDER BY nspname`,
    );
    expect(r.rows).toEqual([
      { schema: 'app', owner: 'labflow_owner' },
      { schema: 'audit', owner: 'labflow_owner' },
      { schema: 'auth', owner: 'labflow_auth' },
      { schema: 'identity', owner: 'labflow_owner' },
      { schema: 'jobs', owner: 'labflow_owner' },
      { schema: 'pgboss', owner: 'labflow_owner' },
      { schema: 'platform', owner: 'labflow_owner' },
    ]);
  });

  it('does not let labflow_owner own or extend the database (SEC-C-05)', async () => {
    const r = await owner.query<{ dba: string; can_create: boolean }>(
      `SELECT pg_get_userbyid(datdba) AS dba,
              has_database_privilege('labflow_owner', current_database(), 'CREATE') AS can_create
         FROM pg_database WHERE datname = current_database()`,
    );
    expect(r.rows[0]?.dba).not.toMatch(/^labflow/);
    expect(r.rows[0]?.can_create).toBe(false);
  });

  it('gives no LabFlow role superuser or BYPASSRLS', async () => {
    const r = await owner.query<{ rolname: string }>(
      `SELECT rolname FROM pg_roles WHERE rolname LIKE 'labflow\\_%'
          AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)`,
    );
    expect(r.rows).toEqual([]);
  });

  it('sets timeouts and search_path on the app role', async () => {
    const r = await owner.query<{ config: string[] }>(
      "SELECT rolconfig AS config FROM pg_roles WHERE rolname = 'labflow_app'",
    );
    expect(r.rows[0]?.config).toEqual(
      expect.arrayContaining([
        'search_path=app, pg_catalog',
        'statement_timeout=15s',
        'idle_in_transaction_session_timeout=30s',
      ]),
    );
  });
});
