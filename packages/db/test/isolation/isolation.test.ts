// Tenant isolation suite (P0-04, P0-05, REQ-TEN-04, SEC-C-13, SEC-C-17). Blocks merge in CI.
// Never skip, weaken or mark this flaky. If it fails, fix the table or the
// fixture, not the suite.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/tenant/with-tenant.js';
import { appUrl, connect, goodTenantTable, ownerUrl } from '../db/helpers.js';
import { FIXTURE_USERS, FIXTURES, type Fixture, type FixtureEntry } from './fixtures.js';
import { formatFailures, runIsolationSuite, type IsolationFailure } from './suite.js';

let owner: pg.Client;
let rawApp: pg.Client;
let db: Database;

beforeAll(async () => {
  owner = await connect(ownerUrl());
  rawApp = await connect(appUrl());
  db = createDatabase({ connectionString: appUrl(), max: 2, applicationName: 'labflow-isolation' });
  // Membership fixtures point at real people (P0-08). Synthetic, fixed ids.
  for (const [i, id] of FIXTURE_USERS.entries()) {
    await owner.query(
      `INSERT INTO identity.users (id, email, full_name) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO NOTHING`,
      [id, `isolation-${String(i + 1)}@example.test`, `Isolation User ${String(i + 1)}`],
    );
  }
});

afterAll(async () => {
  await db.close();
  await rawApp.end();
  await owner.end();
});

describe('tenant isolation, every table in app and audit', () => {
  it('finds no leak between two labs', async () => {
    const result = await runIsolationSuite({ owner, rawApp, db, fixtures: FIXTURES });
    expect(result.tables).toEqual(
      expect.arrayContaining([
        'app.tenants',
        'app.idempotency_keys',
        'app.memberships',
        'app.membership_roles',
        'app.invitations',
        'app.files',
        'app.outbox',
        'audit.audit_events',
        'audit.chain_heads',
      ]),
    );
    // Partitions are discovered and probed directly.
    expect(result.tables.filter((t) => t.startsWith('audit.audit_events_')).length).toBeGreaterThan(
      1,
    );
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
    fixtures: Record<string, FixtureEntry>,
    cleanup?: string,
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
      if (cleanup) await owner.query(cleanup);
      const mine = tables.filter((t) => t.startsWith('app.zz_'));
      if (mine.length > 0) await owner.query(`DROP TABLE IF EXISTS ${mine.join(', ')}`);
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
      ['app.zz_meta_parent', 'app.zz_meta_child'],
      { 'app.zz_meta_parent': synthetic, 'app.zz_meta_child': synthetic },
    );
    expect(failures, formatFailures(failures)).toEqual([]);
  });

  // A child that takes only one kind of parent row, as a request form takes one kind
  // of file. The keys are still proved, with the parent row made for it.
  it.each([
    ['passes with a key that holds', 'tenant_id, p_id', 'tenant_id, id', []],
    ['still catches one that does not', 'p_id', 'id', ['app.zz_meta_pick:cross-link']],
  ])('a parent row of its own: %s', async (_name, from, to, expected) => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_p')}
       CREATE TABLE app.zz_meta_pick (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tenant_id uuid NOT NULL REFERENCES app.tenants (id),
         p_id uuid NOT NULL,
         label text NOT NULL, UNIQUE (tenant_id, id),
         FOREIGN KEY (${from}) REFERENCES app.zz_meta_p (${to}));
       SELECT platform.apply_tenant_rls('app.zz_meta_pick');
       CREATE FUNCTION app.zz_only_picked() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF EXISTS (SELECT 1 FROM app.zz_meta_p WHERE id = NEW.p_id AND label <> 'picked') THEN
           RAISE EXCEPTION 'not picked' USING ERRCODE = '23514';
         END IF;
         RETURN NULL;
       END $$;
       CREATE TRIGGER only_picked AFTER INSERT ON app.zz_meta_pick
         FOR EACH ROW EXECUTE FUNCTION app.zz_only_picked();`,
      ['app.zz_meta_p', 'app.zz_meta_pick'],
      {
        'app.zz_meta_p': synthetic,
        'app.zz_meta_pick': {
          row: synthetic,
          parents: { 'app.zz_meta_p': () => ({ label: 'picked' }) },
        },
      },
      'DROP TABLE app.zz_meta_pick; DROP FUNCTION app.zz_only_picked();',
    );
    expect(checks(failures), formatFailures(failures)).toEqual(expected);
  });

  it('fails a new table that has no fixture', async () => {
    const failures = await suiteWith(goodTenantTable('zz_meta_new'), ['app.zz_meta_new'], {});
    expect(checks(failures)).toEqual(['app.zz_meta_new:fixture-missing']);
  });

  it('fails a fixture for a table that no longer exists', async () => {
    const failures = await suiteWith('SELECT 1', [], { 'app.zz_meta_gone': synthetic });
    expect(checks(failures)).toEqual(['app.zz_meta_gone:fixture-stale']);
  });

  it('catches a table with no RLS at all', async () => {
    const failures = await suiteWith(
      `CREATE TABLE app.zz_meta_open (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tenant_id uuid NOT NULL REFERENCES app.tenants (id),
         label text NOT NULL, UNIQUE (tenant_id, id));`,
      ['app.zz_meta_open'],
      { 'app.zz_meta_open': synthetic },
    );
    expect(checks(failures)).toEqual([
      'app.zz_meta_open:cross-insert',
      'app.zz_meta_open:cross-read',
      'app.zz_meta_open:cross-read-by-id',
      'app.zz_meta_open:cross-update',
      'app.zz_meta_open:no-context-read',
    ]);
  });

  it('catches an extra policy that opens reads', async () => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_read')}
       CREATE POLICY open_read ON app.zz_meta_read FOR SELECT USING (true);`,
      ['app.zz_meta_read'],
      { 'app.zz_meta_read': synthetic },
    );
    expect(checks(failures)).toEqual(
      expect.arrayContaining([
        'app.zz_meta_read:cross-read',
        'app.zz_meta_read:cross-read-by-id',
        'app.zz_meta_read:no-context-read',
      ]),
    );
  });

  it('catches an extra policy that opens inserts', async () => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_write')}
       CREATE POLICY open_insert ON app.zz_meta_write FOR INSERT WITH CHECK (true);`,
      ['app.zz_meta_write'],
      { 'app.zz_meta_write': synthetic },
    );
    expect(checks(failures)).toEqual(['app.zz_meta_write:cross-insert']);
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
      ['app.zz_meta_p', 'app.zz_meta_c'],
      { 'app.zz_meta_p': synthetic, 'app.zz_meta_c': synthetic },
    );
    expect(checks(failures)).toEqual(['app.zz_meta_c:cross-link']);
  });

  // One row per lab: the second row is refused before the foreign key is looked at.
  const onePerLab = (link: string, more = ''): string =>
    `${goodTenantTable('zz_meta_p')}
     CREATE TABLE app.zz_meta_one (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       tenant_id uuid NOT NULL UNIQUE REFERENCES app.tenants (id),
       p_id uuid NOT NULL,
       label text NOT NULL, UNIQUE (tenant_id, id), ${link});
     SELECT platform.apply_tenant_rls('app.zz_meta_one');
     ${more}`;
  const COMPOSITE = 'FOREIGN KEY (tenant_id, p_id) REFERENCES app.zz_meta_p (tenant_id, id)';
  it.each([
    ['passes a composite key', onePerLab(COMPOSITE), null],
    [
      'catches a key that is not composite',
      onePerLab('FOREIGN KEY (p_id) REFERENCES app.zz_meta_p (id)'),
      'FK p_id linked to another lab',
    ],
    [
      'does not take a missing right for the key refusing',
      onePerLab(COMPOSITE, 'REVOKE UPDATE ON app.zz_meta_one FROM labflow_app;'),
      'inconclusive: 42501',
    ],
  ])('one row per lab: %s', async (_name, ddl, detail) => {
    const failures = await suiteWith(ddl, ['app.zz_meta_p', 'app.zz_meta_one'], {
      'app.zz_meta_p': synthetic,
      'app.zz_meta_one': synthetic,
    });
    expect([...new Set(checks(failures))]).toEqual(
      detail === null ? [] : ['app.zz_meta_one:cross-link'],
    );
    if (detail !== null) {
      expect(failures.every((f) => f.detail.startsWith(detail))).toBe(true);
    }
  });

  it('catches deleting another lab row by id', async () => {
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_del')}
       GRANT DELETE ON app.zz_meta_del TO labflow_app;
       CREATE POLICY open_all ON app.zz_meta_del USING (true);`,
      ['app.zz_meta_del'],
      { 'app.zz_meta_del': synthetic },
    );
    expect(checks(failures)).toEqual(
      expect.arrayContaining(['app.zz_meta_del:cross-delete', 'app.zz_meta_del:cross-update']),
    );
  });

  it('fails a refusal for another reason as inconclusive (SEC-C-17)', async () => {
    // Inserts are open, so RLS passes, and a check constraint refuses the app
    // role instead. That proves nothing about RLS and must not count.
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_chk')}
       ALTER TABLE app.zz_meta_chk ADD CONSTRAINT zz_not_app CHECK (current_user <> 'labflow_app');
       CREATE POLICY open_insert ON app.zz_meta_chk FOR INSERT WITH CHECK (true);`,
      ['app.zz_meta_chk'],
      { 'app.zz_meta_chk': synthetic },
    );
    expect(checks(failures)).toEqual(['app.zz_meta_chk:cross-insert']);
    expect(failures.every((f) => f.detail.startsWith('inconclusive: 23514'))).toBe(true);
  });

  it('does not count a refusal from the audit trigger as the table refusing', async () => {
    // The delete itself goes through. Only the audit event for the other lab
    // is refused, by the audit table's policy. The suite must see the leak.
    const failures = await suiteWith(
      `${goodTenantTable('zz_meta_aud')}
       GRANT DELETE ON app.zz_meta_aud TO labflow_app;
       CREATE POLICY open_delete ON app.zz_meta_aud FOR DELETE USING (true);
       CREATE POLICY open_read ON app.zz_meta_aud FOR SELECT USING (true);`,
      ['app.zz_meta_aud'],
      { 'app.zz_meta_aud': synthetic },
    );
    expect(failures).toContainEqual(
      expect.objectContaining({
        table: 'app.zz_meta_aud',
        check: 'cross-delete',
        detail: expect.stringContaining('audit_events') as unknown,
      }),
    );
  });

  it('catches an open read policy on the audit log', async () => {
    const failures = await suiteWith(
      'CREATE POLICY zz_open_read ON audit.audit_events FOR SELECT USING (true);',
      ['audit.audit_events'],
      {},
      'DROP POLICY IF EXISTS zz_open_read ON audit.audit_events;',
    );
    expect(checks(failures)).toEqual(
      expect.arrayContaining([
        'audit.audit_events:cross-read',
        'audit.audit_events:cross-read-by-id',
        'audit.audit_events:no-context-read',
      ]),
    );
  });

  it('catches the app role reading a partition of another lab', async () => {
    const failures = await suiteWith(
      `DO $$ BEGIN
         EXECUTE format('GRANT SELECT ON audit.%I TO labflow_app',
           'audit_events_' || to_char(now() AT TIME ZONE 'UTC', 'YYYY_MM'));
         EXECUTE format('CREATE POLICY zz_open ON audit.%I FOR SELECT USING (true)',
           'audit_events_' || to_char(now() AT TIME ZONE 'UTC', 'YYYY_MM'));
       END $$;`,
      ['audit.audit_events'],
      {},
      `DO $$ BEGIN
         EXECUTE format('REVOKE SELECT ON audit.%I FROM labflow_app',
           'audit_events_' || to_char(now() AT TIME ZONE 'UTC', 'YYYY_MM'));
         EXECUTE format('DROP POLICY IF EXISTS zz_open ON audit.%I',
           'audit_events_' || to_char(now() AT TIME ZONE 'UTC', 'YYYY_MM'));
       END $$;`,
    );
    expect(failures.map((f) => `${f.table}:${f.check}`)).toContainEqual(
      expect.stringMatching(/^audit\.audit_events_\d{4}_\d{2}:(cross-read|no-context-read)$/),
    );
  });
});
