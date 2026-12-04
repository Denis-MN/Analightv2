// The schema guard must pass on the migrated database and must catch each kind
// of break (P0-03, REQ-TEN-01, REQ-TEN-03, CTL-02, ADR-006). Each bad case is
// built inside a transaction that is rolled back.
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
    expect(checks(vs)).toEqual(['rls-enabled', 'rls-forced', 'tenant-immutable', 'tenant-policy']);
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
