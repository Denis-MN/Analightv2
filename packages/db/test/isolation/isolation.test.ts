// Tenant isolation suite (P0-04, REQ-TEN-04). Blocks merge in CI.
// Never skip, weaken or mark this flaky. If it fails, fix the table or the
// fixture, not the suite.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/tenant/with-tenant.js';
import { appUrl, connect, goodTenantTable, ownerUrl } from '../db/helpers.js';
import { FIXTURES, type Fixture } from './fixtures.js';
import { formatFailures, runIsolationSuite, type IsolationFailure } from './suite.js';

let owner: pg.Client;
let rawApp: pg.Client;
let db: Database;

beforeAll(async () => {
  owner = await connect(ownerUrl());
  rawApp = await connect(appUrl());
  db = createDatabase({ connectionString: appUrl(), max: 2, applicationName: 'labflow-isolation' });
});

afterAll(async () => {
  await db.close();
  await rawApp.end();
  await owner.end();
});

describe('tenant isolation, every table in app', () => {
  it('finds no leak between two labs', async () => {
    const result = await runIsolationSuite({ owner, rawApp, db, fixtures: FIXTURES });
    expect(result.tables).toContain('tenants');
    expect(result.failures, formatFailures(result.failures)).toEqual([]);
  });
});

// The suite must catch leaks on its own, without help from the schema guard.
// Each case commits a small table set, runs the suite on it, then drops it.
describe('the suite itself', () => {
  const synthetic: Fixture = () => ({ label: 'synthetic' });

  async function suiteWith(
    ddl: string,
    tables: string[],
    fixtures: Record<string, Fixture>,
  ): Promise<IsolationFailure[]> {
    await owner.query(ddl);
    try {
      const result = await runIsolationSuite({
        owner,
        rawApp,
        db,
        fixtures: { ...FIXTURES, ...fixtures },
        only: (t) => tables.includes(t),
      });
      return result.failures;
    } finally {
      if (tables.length > 0) {
        await owner.query(`DROP TABLE IF EXISTS ${tables.map((t) => `app.${t}`).join(', ')}`);
      }
    }
  }

  const checks = (fs: IsolationFailure[]): string[] =>
    [...new Set(fs.map((f) => `${f.table}:${f.check}`))].sort();

  it('passes a parent and child built with the template', async () => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_parent')}
       CREATE TABLE app.zz_meta_child (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tenant_id uuid NOT NULL REFERENCES app.tenants (id),
         parent_id uuid NOT NULL,
         label text NOT NULL,
         UNIQUE (tenant_id, id),
         FOREIGN KEY (tenant_id, parent_id) REFERENCES app.zz_meta_parent (tenant_id, id));
       SELECT platform.apply_tenant_rls('app.zz_meta_child');`,
      ['zz_meta_parent', 'zz_meta_child'],
      { zz_meta_parent: synthetic, zz_meta_child: synthetic },
    );
    expect(failures, formatFailures(failures)).toEqual([]);
  });

  it('fails a new table that has no fixture', async () => {
    const failures = await suiteWith(goodTenantTable('zz_meta_new'), ['zz_meta_new'], {});
    expect(checks(failures)).toEqual(['zz_meta_new:fixture-missing']);
  });

  it('fails a fixture for a table that no longer exists', async () => {
    const failures = await suiteWith('SELECT 1', [], { zz_meta_gone: synthetic });
    expect(checks(failures)).toEqual(['zz_meta_gone:fixture-stale']);
  });

  it('catches a table with no RLS at all', async () => {
    const failures = await suiteWith(
      `CREATE TABLE app.zz_meta_open (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tenant_id uuid NOT NULL REFERENCES app.tenants (id),
         label text NOT NULL, UNIQUE (tenant_id, id));`,
      ['zz_meta_open'],
      { zz_meta_open: synthetic },
    );
    expect(checks(failures)).toEqual([
      'zz_meta_open:cross-insert',
      'zz_meta_open:cross-read',
      'zz_meta_open:cross-read-by-id',
      'zz_meta_open:cross-update',
      'zz_meta_open:no-context-read',
    ]);
  });

  it('catches an extra policy that opens reads', async () => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_read')}
       CREATE POLICY open_read ON app.zz_meta_read FOR SELECT USING (true);`,
      ['zz_meta_read'],
      { zz_meta_read: synthetic },
    );
    expect(checks(failures)).toEqual(
      expect.arrayContaining([
        'zz_meta_read:cross-read',
        'zz_meta_read:cross-read-by-id',
        'zz_meta_read:no-context-read',
      ]),
    );
  });

  it('catches an extra policy that opens inserts', async () => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_write')}
       CREATE POLICY open_insert ON app.zz_meta_write FOR INSERT WITH CHECK (true);`,
      ['zz_meta_write'],
      { zz_meta_write: synthetic },
    );
    expect(checks(failures)).toEqual(['zz_meta_write:cross-insert']);
  });

  it('catches a foreign key that is not composite', async () => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_p')}
       CREATE TABLE app.zz_meta_c (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tenant_id uuid NOT NULL REFERENCES app.tenants (id),
         p_id uuid NOT NULL REFERENCES app.zz_meta_p (id),
         label text NOT NULL, UNIQUE (tenant_id, id));
       SELECT platform.apply_tenant_rls('app.zz_meta_c');`,
      ['zz_meta_p', 'zz_meta_c'],
      { zz_meta_p: synthetic, zz_meta_c: synthetic },
    );
    expect(checks(failures)).toEqual(['zz_meta_c:cross-link']);
  });

  it('catches deleting another lab row by id', async () => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_del')}
       GRANT DELETE ON app.zz_meta_del TO labflow_app;
       CREATE POLICY open_all ON app.zz_meta_del USING (true);`,
      ['zz_meta_del'],
      { zz_meta_del: synthetic },
    );
    expect(checks(failures)).toEqual(
      expect.arrayContaining(['zz_meta_del:cross-delete', 'zz_meta_del:cross-update']),
    );
  });
});
