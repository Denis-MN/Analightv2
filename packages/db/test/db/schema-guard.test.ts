// The schema guard must pass on the migrated database and must catch each kind
// of break (P0-03, REQ-TEN-01, REQ-TEN-03, CTL-02, ADR-006). Each bad case is
// built inside a transaction that is rolled back. P0-05 adds the audit schema
// (SEC-C-13, REQ-CMP-01, CTL-70).
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkSchema, formatViolations, type Violation } from '../../src/guard/schema-guard.js';
import { connect, goodTenantTable, inRollback, ownerUrl } from './helpers.js';

let owner: pg.Client;

beforeAll(async () => {
  owner = await connect(ownerUrl());
});
afterAll(async () => {
  await owner.end();
});

async function violationsAfter(sql: string): Promise<Violation[]> {
  return inRollback(owner, async () => {
    await owner.query(sql);
    return checkSchema(owner);
  });
}

const checks = (vs: Violation[]): string[] => [...new Set(vs.map((v) => v.check))].sort();

describe('schema guard on the migrated database', () => {
  it('finds no violations', async () => {
    const violations = await checkSchema(owner);
    expect(violations, formatViolations(violations)).toEqual([]);
  });

  it('accepts a table built with the RLS template', async () => {
    const violations = await violationsAfter(goodTenantTable('zz_guard_good'));
    expect(violations, formatViolations(violations)).toEqual([]);
  });

  it('accepts a composite FK between tenant tables', async () => {
    const violations = await violationsAfter(`
      ${goodTenantTable('zz_guard_parent')}
      CREATE TABLE app.zz_guard_child (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES app.tenants (id),
        parent_id uuid NOT NULL,
        UNIQUE (tenant_id, id),
        FOREIGN KEY (tenant_id, parent_id) REFERENCES app.zz_guard_parent (tenant_id, id)
      );
      SELECT platform.apply_tenant_rls('app.zz_guard_child');`);
    expect(violations, formatViolations(violations)).toEqual([]);
  });
});

describe('schema guard catches', () => {
  it('a table with no RLS and no policy', async () => {
    const vs = await violationsAfter(`
      CREATE TABLE app.zz_bad (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES app.tenants (id),
        UNIQUE (tenant_id, id));`);
    expect(checks(vs)).toEqual([
      'audit-row-change',
      'rls-enabled',
      'rls-forced',
      'tenant-immutable',
      'tenant-policy',
    ]);
  });

  it('RLS enabled but not forced', async () => {
    const vs = await violationsAfter(`
      ${goodTenantTable('zz_bad')}
      ALTER TABLE app.zz_bad NO FORCE ROW LEVEL SECURITY;`);
    expect(checks(vs)).toEqual(['rls-forced']);
  });

  it('an extra USING (true) policy', async () => {
    const vs = await violationsAfter(`
      ${goodTenantTable('zz_bad')}
      CREATE POLICY open_read ON app.zz_bad FOR SELECT USING (true);`);
    expect(checks(vs)).toEqual(['no-true-policy', 'tenant-policy']);
  });

  it('a permissive policy that widens the tenant check', async () => {
    const vs = await violationsAfter(`
      ${goodTenantTable('zz_bad')}
      CREATE POLICY wide ON app.zz_bad FOR SELECT
        USING (tenant_id = app.current_tenant_id() OR label = 'shared');`);
    expect(checks(vs)).toEqual(['tenant-policy']);
  });

  it('a nullable tenant_id with no FK to tenants', async () => {
    const vs = await violationsAfter(`
      CREATE TABLE app.zz_bad (id uuid PRIMARY KEY, tenant_id uuid, UNIQUE (tenant_id, id));
      SELECT platform.apply_tenant_rls('app.zz_bad');`);
    expect(checks(vs)).toEqual(['tenant-column', 'tenant-fk']);
  });

  it('a tenant table with no tenant_id at all', async () => {
    const vs = await violationsAfter(`
      CREATE TABLE app.zz_bad (id uuid PRIMARY KEY);
      ALTER TABLE app.zz_bad ENABLE ROW LEVEL SECURITY;
      ALTER TABLE app.zz_bad FORCE ROW LEVEL SECURITY;`);
    expect(checks(vs)).toEqual([
      'audit-row-change',
      'composite-key',
      'tenant-column',
      'tenant-fk',
      'tenant-immutable',
      'tenant-policy',
    ]);
  });

  it('a missing UNIQUE (tenant_id, id)', async () => {
    const vs = await violationsAfter(`
      CREATE TABLE app.zz_bad (id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES app.tenants (id));
      SELECT platform.apply_tenant_rls('app.zz_bad');`);
    expect(checks(vs)).toEqual(['composite-key']);
  });

  it('a single-column FK between tenant tables', async () => {
    const vs = await violationsAfter(`
      ${goodTenantTable('zz_parent')}
      CREATE TABLE app.zz_child (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES app.tenants (id),
        parent_id uuid NOT NULL REFERENCES app.zz_parent (id),
        UNIQUE (tenant_id, id));
      SELECT platform.apply_tenant_rls('app.zz_child');`);
    expect(checks(vs)).toEqual(['composite-fk']);
  });

  it('ON DELETE CASCADE', async () => {
    const vs = await violationsAfter(`
      ${goodTenantTable('zz_parent')}
      CREATE TABLE app.zz_child (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES app.tenants (id),
        parent_id uuid NOT NULL, UNIQUE (tenant_id, id),
        FOREIGN KEY (tenant_id, parent_id) REFERENCES app.zz_parent (tenant_id, id) ON DELETE CASCADE);
      SELECT platform.apply_tenant_rls('app.zz_child');`);
    expect(checks(vs)).toEqual(['no-cascade']);
  });

  it('a disabled tenant_id trigger', async () => {
    const vs = await violationsAfter(`
      ${goodTenantTable('zz_bad')}
      ALTER TABLE app.zz_bad DISABLE TRIGGER tenant_id_immutable;`);
    expect(checks(vs)).toEqual(['tenant-immutable']);
  });

  it('DELETE, TRUNCATE, REFERENCES or TRIGGER granted to the app role', async () => {
    const vs = await violationsAfter(`
      ${goodTenantTable('zz_bad')}
      GRANT DELETE, TRUNCATE, REFERENCES, TRIGGER ON app.zz_bad TO labflow_app;`);
    expect(vs.filter((v) => v.check === 'app-table-rights')).toHaveLength(4);
  });

  it('the app role gaining CREATE on a schema', async () => {
    const vs = await violationsAfter('GRANT CREATE ON SCHEMA app TO labflow_app;');
    expect(vs).toEqual([
      { check: 'role-rights', object: 'app_create_app', detail: 'must be false' },
    ]);
  });

  it('a SECURITY DEFINER function without a pinned search_path', async () => {
    const vs = await violationsAfter(`
      CREATE FUNCTION app.zz_definer() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';
      GRANT EXECUTE ON FUNCTION app.zz_definer() TO PUBLIC;`);
    expect(vs.map((v) => v.detail).sort()).toEqual([
      'SECURITY DEFINER executable by PUBLIC',
      'SECURITY DEFINER without SET search_path',
      'labflow_jobs may execute it but it is not listed',
    ]);
  });

  it('a global table pointing at tenant data', async () => {
    // Not in GLOBAL_TABLES, so the guard treats it as a tenant table missing
    // everything. Either way the build fails.
    const vs = await violationsAfter(`
      CREATE TABLE app.zz_global (id uuid PRIMARY KEY, tenant_ref uuid REFERENCES app.tenants (id));
      ALTER TABLE app.zz_global ENABLE ROW LEVEL SECURITY;
      ALTER TABLE app.zz_global FORCE ROW LEVEL SECURITY;`);
    expect(vs.length).toBeGreaterThan(0);
  });
});

// The partition for the current or next UTC month, by name.
const partition = (offset: 0 | 1): string =>
  `audit.audit_events_' || to_char((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '${String(offset)} month'), 'YYYY_MM') || '`;
const onPartition = (offset: 0 | 1, statement: string): string =>
  `DO $$ BEGIN EXECUTE '${statement.replace('%P', partition(offset))}'; END $$;`;

describe('schema guard catches in the audit schema (SEC-C-13)', () => {
  it('a tenant table without the audit trigger', async () => {
    const vs = await violationsAfter(`
      ${goodTenantTable('zz_bad')}
      DROP TRIGGER audit_row_change ON app.zz_bad;`);
    expect(checks(vs)).toEqual(['audit-row-change']);
  });

  it('a disabled audit trigger on a tenant table', async () => {
    const vs = await violationsAfter('ALTER TABLE app.tenants DISABLE TRIGGER audit_row_change;');
    expect(checks(vs)).toEqual(['audit-row-change']);
  });

  it('a disabled stamp trigger on the events table', async () => {
    const vs = await violationsAfter('ALTER TABLE audit.audit_events DISABLE TRIGGER audit_stamp;');
    expect(checks(vs)).toEqual(['audit-triggers']);
  });

  it('the append only trigger disabled on one partition', async () => {
    const vs = await violationsAfter(
      onPartition(0, 'ALTER TABLE %P DISABLE TRIGGER audit_append_only'),
    );
    expect(checks(vs)).toEqual(['audit-triggers']);
    expect(vs.map((v) => v.object)).toContainEqual(
      expect.stringMatching(/^audit\.audit_events_\d{4}_\d{2}\.audit_append_only$/),
    );
  });

  it('a partition without its TRUNCATE guard', async () => {
    const vs = await violationsAfter(onPartition(1, 'DROP TRIGGER audit_no_truncate ON %P'));
    expect(checks(vs)).toEqual(['audit-triggers']);
  });

  it('a seal trigger that is not deferred to commit', async () => {
    const vs = await violationsAfter(`
      DROP TRIGGER audit_seal ON audit.audit_events;
      CREATE TRIGGER audit_seal AFTER INSERT ON audit.audit_events
        FOR EACH ROW EXECUTE FUNCTION audit.tg_seal_event();`);
    expect(checks(vs)).toEqual(['audit-triggers']);
  });

  it('an extra trigger on the events table', async () => {
    const vs = await violationsAfter(`
      CREATE FUNCTION audit.zz_tg() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
      CREATE TRIGGER zz_rewrite BEFORE INSERT ON audit.audit_events
        FOR EACH ROW EXECUTE FUNCTION audit.zz_tg();`);
    expect(checks(vs)).toEqual(['audit-triggers']);
  });

  it.each([
    ['UPDATE on events', 'GRANT UPDATE ON audit.audit_events TO labflow_app'],
    ['UPDATE on one column', 'GRANT UPDATE (changes) ON audit.audit_events TO labflow_app'],
    ['DELETE on events', 'GRANT DELETE ON audit.audit_events TO labflow_app'],
    ['SELECT on chain heads', 'GRANT SELECT ON audit.chain_heads TO labflow_app'],
  ])('the app role gaining %s', async (_label, grant) => {
    const vs = await violationsAfter(`${grant};`);
    expect(vs.some((v) => v.check === 'audit-app-rights')).toBe(true);
  });

  it('the app role gaining SELECT on a partition', async () => {
    const vs = await violationsAfter(onPartition(0, 'GRANT SELECT ON %P TO labflow_app'));
    expect(checks(vs)).toEqual(['audit-app-rights']);
  });

  it('the app role losing INSERT on events', async () => {
    const vs = await violationsAfter('REVOKE INSERT ON audit.audit_events FROM labflow_app;');
    expect(vs).toEqual([
      {
        check: 'audit-app-rights',
        object: 'audit.audit_events',
        detail: 'labflow_app needs INSERT',
      },
    ]);
  });

  it('RLS not forced on a partition', async () => {
    const vs = await violationsAfter(onPartition(0, 'ALTER TABLE %P NO FORCE ROW LEVEL SECURITY'));
    expect(checks(vs)).toEqual(['audit-rls']);
  });

  it('an open read policy on the events table', async () => {
    const vs = await violationsAfter(
      'CREATE POLICY open_read ON audit.audit_events FOR SELECT USING (true);',
    );
    expect(checks(vs)).toEqual(['audit-policy', 'no-true-policy']);
  });

  it('no partition for next month', async () => {
    const vs = await violationsAfter(onPartition(1, 'DROP TABLE %P'));
    expect(checks(vs)).toEqual(['audit-partitions']);
  });
});

describe('schema guard catches in the identity schema (P0-07, security/15)', () => {
  it('any table grant to the app role', async () => {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      const vs = await violationsAfter(`GRANT ${priv} ON identity.sessions TO labflow_app`);
      expect(checks(vs), priv).toContain('identity-app-rights');
    }
  });

  it('a column grant to the app role', async () => {
    const vs = await violationsAfter('GRANT SELECT (email) ON identity.users TO labflow_app');
    expect(checks(vs)).toContain('identity-app-rights');
  });

  it('a new function the app role may execute', async () => {
    const vs = await violationsAfter(`
      CREATE FUNCTION identity.list_everyone() RETURNS SETOF text
        LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
        AS $$ SELECT email FROM identity.users $$;
      GRANT EXECUTE ON FUNCTION identity.list_everyone() TO labflow_app;`);
    expect(vs.map((v) => v.object)).toContain('identity.list_everyone()');
  });

  it('a listed function whose signature changed', async () => {
    const vs = await violationsAfter(`
      DROP FUNCTION identity.session_touch(uuid);
      CREATE FUNCTION identity.session_touch(p uuid, q int) RETURNS void
        LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT $$;
      GRANT EXECUTE ON FUNCTION identity.session_touch(uuid, int) TO labflow_app;`);
    expect(vs.map((v) => v.object)).toEqual(
      expect.arrayContaining([
        'identity.session_touch(uuid)',
        'identity.session_touch(uuid,integer)',
      ]),
    );
  });

  it('a listed function that is no longer SECURITY DEFINER', async () => {
    const vs = await violationsAfter(
      'ALTER FUNCTION identity.session_touch(uuid) SECURITY INVOKER',
    );
    expect(checks(vs)).toContain('identity-functions');
  });

  it('a definer function without a pinned search_path', async () => {
    const vs = await violationsAfter(
      'ALTER FUNCTION identity.session_touch(uuid) RESET search_path',
    );
    expect(checks(vs)).toContain('definer-hygiene');
  });

  it('the sign-in chain or append-only trigger disabled', async () => {
    for (const trigger of ['auth_events_chain', 'auth_events_append_only', 'users_disabled']) {
      const table = trigger === 'users_disabled' ? 'users' : 'auth_events';
      const vs = await violationsAfter(`ALTER TABLE identity.${table} DISABLE TRIGGER ${trigger}`);
      expect(checks(vs), trigger).toContain('identity-triggers');
    }
  });

  it('the app role gaining CREATE on identity', async () => {
    const vs = await violationsAfter('GRANT CREATE ON SCHEMA identity TO labflow_app');
    expect(checks(vs)).toContain('role-rights');
  });
});

describe('schema guard catches in the queue schemas (P0-10a, security/21 Q3)', () => {
  it.each([
    [
      'the app role reading the queue',
      'GRANT USAGE ON SCHEMA pgboss TO labflow_app',
      'jobs-rights',
    ],
    [
      'the app role reading a pointer',
      'GRANT SELECT ON jobs.pending TO labflow_app',
      'jobs-grants',
    ],
    ['any right on bam', 'GRANT SELECT ON pgboss.bam TO labflow_jobs', 'jobs-grants'],
    [
      'a right on a queue setting',
      'GRANT UPDATE (table_name) ON pgboss.queue TO labflow_jobs',
      'jobs-grants',
    ],
    ['a wider right', 'GRANT UPDATE ON pgboss.version TO labflow_jobs', 'jobs-grants'],
    ['a right for PUBLIC', 'GRANT SELECT ON pgboss.job TO PUBLIC', 'jobs-grants'],
    [
      'a right that can be passed on',
      'GRANT SELECT ON pgboss.version TO labflow_jobs WITH GRANT OPTION',
      'jobs-grants',
    ],
    ['a missing right', 'REVOKE DELETE ON pgboss.job_common FROM labflow_jobs', 'jobs-grants'],
    ['the queue role in app', 'GRANT USAGE ON SCHEMA app TO labflow_jobs', 'jobs-rights'],
    ['the queue role on a lab table', 'GRANT SELECT ON app.outbox TO labflow_jobs', 'jobs-grants'],
    [
      'the queue role on one identity column',
      'GRANT SELECT (email) ON identity.users TO labflow_jobs',
      'jobs-grants',
    ],
    [
      'an unlisted function',
      'GRANT EXECUTE ON FUNCTION pgboss.create_queue(text, jsonb) TO labflow_jobs',
      'jobs-functions',
    ],
    [
      'the app role running a jobs function',
      'GRANT EXECUTE ON FUNCTION jobs.take_pending() TO labflow_app',
      'jobs-functions',
    ],
    [
      'a missing function right',
      'REVOKE EXECUTE ON FUNCTION jobs.take_pending() FROM labflow_jobs',
      'jobs-functions',
    ],
    [
      'a pg-boss function made a definer',
      'ALTER FUNCTION pgboss.job_now() SECURITY DEFINER',
      'jobs-functions',
    ],
    ['a pointer trigger gone', 'DROP TRIGGER outbox_pointer ON app.outbox', 'jobs-triggers'],
    [
      'a pointer trigger switched off',
      'ALTER TABLE identity.email_outbox DISABLE TRIGGER email_outbox_pointer',
      'jobs-triggers',
    ],
  ])('%s', async (_name, change, check) => {
    expect(checks(await violationsAfter(change))).toEqual([check]);
  });
});
