// Which roles may take each step of a result, held by the database too (SEC-C-79). REQ-ACC-03,
// REQ-LAB-07, REQ-LAB-09, REQ-LAB-11, REQ-SET-09. Synthetic data only.
import { permissionsOf, ROLE_KEYS, type Permission, type RoleKey } from '@labflow/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { asOwner, db, join, setUp, sign, useBench } from './bench.js';

useBench();

const MODES = ['none', 'single', 'two_step'] as const;
/** What the API asks for (contracts, and allowed() in results/approvals.ts). */
const NEEDS: Readonly<Record<string, (mode: string) => readonly Permission[]>> = {
  enter: () => ['results.enter'],
  release: () => ['results.enter'],
  amend: () => ['results.amend'],
  check: () => ['results.check'],
  approve: (mode) =>
    mode === 'two_step' ? ['results.approve'] : ['results.approve', 'results.check'],
};

it('the database and the API have the same roles for each step, in every mode', async () => {
  for (const mode of MODES) {
    for (const [step, needs] of Object.entries(NEEDS)) {
      const [row] = await asOwner(
        '00000000-0000-4000-8000-000000000000',
        sql`SELECT app.result_step_roles(${step}, ${mode}) AS roles`,
      );
      const api = ROLE_KEYS.filter((r) => needs(mode).some((p) => permissionsOf([r]).has(p)));
      expect([...(row?.['roles'] as string[])].sort(), `${step}, ${mode}`).toEqual([...api].sort());
    }
  }
  const [other] = await asOwner(
    '00000000-0000-4000-8000-000000000000',
    sql`SELECT app.result_step_roles('something', 'single') AS a,
               app.result_step_roles('approve', NULL) AS b`,
  );
  // An unknown step is for nobody, and an unknown mode is the strict one.
  expect(other).toEqual({ a: [], b: ['pathologist'] });
});

describe('the database refuses the step itself', () => {
  const failsWith = (constraint: string) => ({ cause: { constraint } });
  async function start() {
    const t = await setUp();
    const as = (userId: string, query: SQL) =>
      db.withTenant({ tenantId: t.lab, userId, requestId: 'test-app' }, (tx) => tx.execute(query));
    const visit = await t.order();
    const [test] = await t.testsOf(visit);
    if (!test) throw new Error('no test');
    const mode = (value: string) =>
      asOwner(
        t.lab,
        sql`INSERT INTO app.lab_approval_settings (tenant_id, approval_mode, updated_by)
            VALUES (${t.lab}, ${value}, ${t.desk})
            ON CONFLICT (tenant_id) DO UPDATE SET approval_mode = excluded.approval_mode`,
      );
    const enter = (version: number, reason: string | null = null) =>
      sql`INSERT INTO app.result_versions (tenant_id, order_test_id, version_no, kind, result_value,
            numeric_value, amendment_reason)
          VALUES (${t.lab}, ${test}, ${version}, 'number', '5', 5, ${reason})`;
    const newest = sql`FROM app.result_versions r WHERE r.order_test_id = ${test}
                        ORDER BY r.version_no DESC LIMIT 1`;
    const step = (name: string) =>
      sql`INSERT INTO app.result_approvals (tenant_id, result_version_id, step)
          SELECT r.tenant_id, r.id, ${name} ${newest}`;
    const back = sql`INSERT INTO app.result_returns (tenant_id, result_version_id, comment)
                     SELECT r.tenant_id, r.id, 'x' ${newest}`;
    const withdraw = sql`INSERT INTO app.result_withdrawals (tenant_id, result_version_id)
                         SELECT r.tenant_id, r.id ${newest}`;
    const people = {} as Record<RoleKey, string>;
    for (const role of ROLE_KEYS) {
      people[role] = await join(t.lab, role);
      // So that only the role is missing, never the signature.
      await sign(t.lab, people[role]);
    }
    const onlyFor = async (roles: readonly RoleKey[], query: SQL, constraint: string) => {
      for (const role of ROLE_KEYS.filter((r) => !roles.includes(r))) {
        await expect(as(people[role], query), role).rejects.toMatchObject(failsWith(constraint));
      }
    };
    return { ...t, as, mode, enter, step, back, withdraw, people, onlyFor };
  }

  it('Two-step: a Manager checks, a Doctor approves, and nobody else', async () => {
    const t = await start();
    await t.mode('two_step');
    await t.onlyFor(['lab_admin', 'lab_manager', 'pathologist', 'lab_technician'], t.enter(1), 'result_versions_role'); // prettier-ignore
    await t.as(t.people.lab_technician, t.enter(1));
    await t.onlyFor(['lab_manager', 'lab_technician'], t.step('check'), 'result_approvals_role');
    await t.onlyFor(['lab_manager'], t.back, 'result_returns_role');
    await t.as(t.people.lab_manager, t.step('check'));
    await t.onlyFor(['pathologist', 'lab_manager', 'lab_technician'], t.step('approve'), 'result_approvals_role'); // prettier-ignore
    // It is checked now, so sending it back is for the Doctor.
    await t.onlyFor(['pathologist'], t.back, 'result_returns_role');
    await t.as(t.people.pathologist, t.step('approve'));
    await t.onlyFor(['lab_admin', 'lab_manager', 'pathologist'], t.enter(2, 'Synthetic'), 'result_versions_role'); // prettier-ignore
    await t.as(t.people.lab_admin, t.enter(2, 'Synthetic'));
    await t.onlyFor(['lab_admin', 'lab_manager', 'pathologist'], t.withdraw, 'result_withdrawals_role'); // prettier-ignore
    await t.as(t.people.lab_admin, t.withdraw);
  });

  it('One approval: a Manager or a Doctor, never a Lab Admin alone (REQ-ACC-03)', async () => {
    const t = await start();
    await t.as(t.people.lab_technician, t.enter(1));
    await t.onlyFor(['lab_manager', 'pathologist'], t.step('approve'), 'result_approvals_role');
    await t.as(t.people.lab_manager, t.step('approve'));
  });

  it('a role that was taken away no longer counts', async () => {
    const t = await start();
    await t.as(t.people.lab_technician, t.enter(1));
    await asOwner(
      t.lab,
      sql`UPDATE app.membership_roles r SET revoked_at = now(), revoked_by = ${t.desk}
            FROM app.memberships m
           WHERE m.id = r.membership_id AND m.user_id = ${t.people.lab_manager}`,
    );
    await expect(t.as(t.people.lab_manager, t.step('approve'))).rejects.toMatchObject(failsWith('result_approvals_role')); // prettier-ignore
  });
});
