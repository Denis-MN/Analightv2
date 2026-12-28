// Amending a released result, against Postgres (P1-10e). REQ-LAB-06, REQ-LAB-10,
// REQ-LAB-11, REQ-SET-05, REQ-ACC-16, D-04, D-52, CTL-42. Synthetic people only (D-45,
// D-73).
import type { LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { listApprovals, ResponseOf, RoleKey } from '@labflow/contracts';
import { asOwner, call, code, db, join, pointers, setUp, sign, useBench } from './bench.js';

useBench();

type Queue = ResponseOf<typeof listApprovals>;
const answer = (r: LightMyRequestResponse) => [r.statusCode, r.statusCode < 300 ? null : code(r)];
const DONE = [204, null];
const SAVED = [200, null];
const STALE = 16 * 60;

async function start(settings: { mode?: string; twoPeople?: boolean; days?: number } = {}) {
  const bench = await setUp();
  const { lab, order, testsOf, enter } = bench;
  const [admin, manager, doctor, both] = [
    await join(lab, 'lab_admin'),
    await join(lab, 'lab_manager'),
    await join(lab, 'pathologist'),
    await join(lab, 'lab_admin', 'pathologist'),
  ];
  for (const who of [manager, doctor, both]) await sign(lab, who);
  const { mode = 'single', twoPeople = false, days = 30 } = settings;
  const policy = async (version: number, change: object) =>
    call(admin, 'PUT', `/labs/${lab}/settings/approval-policy`, {
      version,
      mode,
      twoPeople,
      amendmentDays: days,
      ...change,
    });
  expect((await policy(0, {})).statusCode).toBe(200);
  const amend = (test: string, as: string, body: object = {}, age = 0) =>
    call(
      as,
      'POST',
      `/labs/${lab}/order-tests/${test}/amendments`,
      { version: 1, value: '6', note: null, reason: 'Synthetic reason', confirmed: false, ...body },
      undefined,
      age,
    );
  const withdraw = (test: string, as: string, version = 2, age = 0) =>
    call(as, 'POST', `/labs/${lab}/order-tests/${test}/amendments/withdraw`, { version }, undefined, age); // prettier-ignore
  const decide = (as: string, visit: string, test: string, version = 1, step = 'approve') =>
    call(as, 'POST', `/labs/${lab}/visits/${visit}/approvals`, {
      step,
      tests: [{ id: test, version }],
    });
  const back = (as: string, visit: string, test: string, version = 2) =>
    call(as, 'POST', `/labs/${lab}/visits/${visit}/returns`, {
      comment: 'Synthetic comment',
      tests: [{ id: test, version }],
    });
  const queue = async (status: string, as = doctor): Promise<Queue> =>
    (await call(as, 'GET', `/labs/${lab}/approvals?status=${status}`)).json<Queue>();
  /** A visit with one released result, 5. */
  const released = async (options?: Parameters<typeof order>[1]) => {
    const visit = await order(undefined, options);
    const [test = ''] = await testsOf(visit);
    await enter(test, '5');
    if (mode === 'two_step') expect(answer(await decide(manager, visit, test, 1, 'check'))).toEqual(DONE); // prettier-ignore
    expect(answer(await decide(doctor, visit, test))).toEqual(DONE);
    return { visit, test };
  };
  const look = async (visit: string, as = doctor) => {
    const r = await bench.get(`visits/${visit}/results`, as);
    expect(r.statusCode, r.body).toBe(200);
    const [test] = r.json<Awaited<ReturnType<typeof bench.bench>>>().tests;
    if (!test) throw new Error('no test');
    return test;
  };
  /** As if it had been released that long ago. */
  const age = (days: number) =>
    asOwner(
      lab,
      sql`UPDATE app.result_approvals SET approved_at = approved_at - make_interval(days => ${days})`,
    );
  // prettier-ignore
  return { ...bench, admin, manager, doctor, both, policy, amend, withdraw, decide, back, queue, released, look, age };
}
const as = (lab: string, userId: string, query: SQL) =>
  db.withTenant({ tenantId: lab, userId, requestId: 'test' }, (tx) => tx.execute(query));
const broken = (constraint: string) => ({ cause: { constraint } });

describe('an amendment (REQ-LAB-10, D-04)', () => {
  it('is a new version with a reason, and goes back to Approvals', async () => {
    const t = await start();
    const { visit, test } = await t.released();
    const r = await t.amend(test, t.doctor, { note: 'Synthetic note' });
    expect(r.json()).toEqual({ version: 2, flag: 'normal', stage: 'approve' });
    expect(await t.look(visit)).toMatchObject({
      stage: 'approve',
      result: { version: 2, value: '6', note: 'Synthetic note', reason: 'Synthetic reason' },
      // The one that counts until the new one is approved.
      amends: { version: 1, value: '5', reason: null, steps: [{ step: 'approve' }] },
      amending: { open: true, allowed: true },
    });
    expect((await t.queue('approve')).data).toMatchObject([
      { visitId: visit, unfinished: 0, tests: [{ id: test, version: 2, amends: true }] },
    ]);
    expect(answer(await t.decide(t.doctor, visit, test, 2))).toEqual(DONE);
    expect(await t.look(visit)).toMatchObject({
      stage: 'released',
      result: { version: 2, value: '6' },
      amends: null,
    });
    // The original stays, with who approved it.
    expect(await t.versions(test)).toMatchObject([
      { version: 2, reason: 'Synthetic reason', steps: [{ step: 'approve' }] },
      { version: 1, value: '5', reason: null, steps: [{ step: 'approve' }] },
    ]);
  });

  it('can be amended again after it is released', async () => {
    const t = await start();
    const { visit, test } = await t.released();
    await t.amend(test, t.doctor);
    await t.decide(t.doctor, visit, test, 2);
    expect(answer(await t.amend(test, t.doctor, { version: 2, value: '7' }))).toEqual(SAVED);
    expect(await t.look(visit)).toMatchObject({ result: { version: 3 }, amends: { version: 2 } });
  });

  it('is the only way to change a released result', async () => {
    const t = await start();
    const { test } = await t.released();
    expect(answer(await t.put(test, '6', { version: 1 }))).toEqual([409, 'RESULT_RELEASED']);
    await t.amend(test, t.doctor);
    // Nor can the bench change an amendment that waits.
    expect(answer(await t.put(test, '7', { version: 2 }))).toEqual([409, 'RESULT_RELEASED']);
    expect(await t.versions(test)).toHaveLength(2);
  });

  it('needs a released result', async () => {
    const t = await start();
    const visit = await t.order();
    const [test = ''] = await t.testsOf(visit);
    expect(answer(await t.amend(test, t.doctor))).toEqual([409, 'VERSION_CONFLICT']);
    await t.enter(test, '5');
    expect(answer(await t.amend(test, t.doctor))).toEqual([409, 'RESULT_NOT_RELEASED']);
    expect((await t.look(visit)).amending).toBeNull();
  });

  it('needs a reason, and something that changed', async () => {
    const t = await start();
    const { test } = await t.released();
    for (const reason of ['', '   ', 'x'.repeat(1001)]) {
      expect(pointers(await t.amend(test, t.doctor, { reason }))[0]?.[0]).toBe('/body/reason');
    }
    expect(pointers(await t.amend(test, t.doctor, { value: '5' }))).toEqual([
      ['/body/value', 'unchanged'],
    ]);
    expect(pointers(await t.amend(test, t.doctor, { value: 'x' }))).toEqual([
      ['/body/value', 'not_a_number'],
    ]);
    expect(pointers(await t.amend(test, t.doctor, { value: '50' }))).toEqual([
      ['/body/confirmed', 'critical'],
    ]);
    expect(await t.versions(test)).toHaveLength(1);
    // A note alone is something.
    expect(answer(await t.amend(test, t.doctor, { value: '5', note: 'New' }))).toEqual(SAVED);
  });

  it('saves nothing twice, and nothing over what someone else saved', async () => {
    const t = await start();
    const { test } = await t.released();
    expect((await t.amend(test, t.doctor)).json()).toMatchObject({ version: 2 });
    expect((await t.amend(test, t.doctor)).json()).toMatchObject({ version: 2 });
    expect(answer(await t.amend(test, t.manager, { value: '7' }))).toEqual([409, 'VERSION_CONFLICT']); // prettier-ignore
    const both = await Promise.all([
      t.amend(test, t.doctor, { version: 2, value: '8' }),
      t.amend(test, t.manager, { version: 2, value: '9' }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await t.versions(test)).toHaveLength(3);
  });

  it('goes through both steps and three people in Two-step', async () => {
    const t = await start({ mode: 'two_step' });
    const { visit, test } = await t.released();
    expect((await t.amend(test, t.doctor)).json()).toMatchObject({ stage: 'check' });
    expect(answer(await t.decide(t.manager, visit, test, 2, 'check'))).toEqual(DONE);
    expect(answer(await t.decide(t.doctor, visit, test, 2))).toEqual([409, 'TWO_PEOPLE_RULE']);
    expect(answer(await t.decide(t.both, visit, test, 2))).toEqual(DONE);
  });
});

describe('who may amend (REQ-LAB-10, REQ-LAB-11, REQ-ACC-16)', () => {
  it.each([
    ['doctor', 200],
    ['manager', 200],
    ['admin', 200],
    ['technician', 403],
    ['desk', 403],
  ] as const)('in time, the %s: %i', async (who, status) => {
    const t = await start();
    const { visit, test } = await t.released();
    if (who !== 'desk') {
      expect((await t.look(visit, t[who])).amending?.allowed).toBe(status === 200);
    }
    expect((await t.amend(test, t[who])).statusCode).toBe(status);
  });

  it.each([['finance_officer'], ['auditor']] as RoleKey[][])('never a %s', async (role) => {
    const t = await start();
    const { test } = await t.released();
    const who = await join(t.lab, role);
    expect(answer(await t.amend(test, who))).toEqual([403, 'FORBIDDEN']);
    expect(answer(await t.withdraw(test, who))).toEqual([403, 'FORBIDDEN']);
  });

  it('needs a fresh code, to amend and to withdraw', async () => {
    const t = await start();
    const { test } = await t.released();
    expect(answer(await t.amend(test, t.doctor, {}, STALE))).toEqual([401, 'MFA_REQUIRED']);
    await t.amend(test, t.doctor);
    expect(answer(await t.withdraw(test, t.doctor, 2, STALE))).toEqual([401, 'MFA_REQUIRED']);
  });

  it('after the time of the lab only a Lab Admin who is also a Doctor (CTL-42)', async () => {
    const t = await start({ days: 10 });
    const { visit, test } = await t.released();
    await t.age(9);
    expect((await t.look(visit)).amending).toMatchObject({ open: true, allowed: true });
    await t.age(2);
    for (const who of [t.doctor, t.admin, t.manager]) {
      expect((await t.look(visit, who)).amending).toMatchObject({ open: false, allowed: false });
      expect(answer(await t.amend(test, who))).toEqual([409, 'AMENDMENTS_CLOSED']);
    }
    expect((await t.look(visit, t.both)).amending).toMatchObject({ open: false, allowed: true });
    expect(answer(await t.amend(test, t.both))).toEqual(SAVED);
    // The database says so too, whatever asked it.
    await expect(
      as(
        t.lab,
        t.doctor,
        sql`INSERT INTO app.result_versions (tenant_id, order_test_id, version_no,
            kind, result_value, numeric_value, amendment_reason)
          VALUES (${t.lab}, ${test}, 3, 'number', '7', 7, 'x')`,
      ),
    ).rejects.toMatchObject(broken('result_versions_window'));
  });

  it('a late one is refused to someone who lost one of the two roles', async () => {
    const t = await start();
    const { test } = await t.released();
    await t.age(31);
    await asOwner(
      t.lab,
      sql`UPDATE app.membership_roles r SET revoked_at = now(), revoked_by = ${t.admin}
            FROM app.memberships m
           WHERE m.id = r.membership_id AND m.user_id = ${t.both} AND r.role = 'lab_admin'`,
    );
    expect(answer(await t.amend(test, t.both))).toEqual([409, 'AMENDMENTS_CLOSED']);
  });

  it('follows the time the lab chose, also for results released before', async () => {
    const t = await start({ days: 10 });
    const { visit, test } = await t.released();
    await t.age(20);
    expect((await t.policy(1, { amendmentDays: 60 })).statusCode).toBe(200);
    expect((await t.look(visit)).amending).toMatchObject({ open: true });
    expect(answer(await t.amend(test, t.doctor))).toEqual(SAVED);
  });

  it('counts the time from the last release', async () => {
    const t = await start();
    const { visit, test } = await t.released();
    await t.age(31);
    await t.amend(test, t.both);
    await t.decide(t.doctor, visit, test, 2);
    expect((await t.look(visit)).amending).toMatchObject({ open: true, allowed: true });
  });

  it('nothing in a suspended lab', async () => {
    const t = await start();
    const { test } = await t.released();
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'suspended'`);
    // To anyone but its admins such a lab isn't there. They can only read it.
    expect(answer(await t.amend(test, t.doctor))).toEqual([404, 'LAB_NOT_FOUND']);
    for (const refused of [await t.amend(test, t.both), await t.withdraw(test, t.both)]) {
      expect(answer(refused)).toEqual([403, 'LAB_READ_ONLY']);
    }
  });
});

describe('sent back (REQ-LAB-15) and withdrawn (W-10)', () => {
  it('an amendment that was sent back is changed with a reason again', async () => {
    const t = await start();
    const { visit, test } = await t.released();
    await t.amend(test, t.manager);
    expect(answer(await t.back(t.doctor, visit, test))).toEqual(DONE);
    expect(await t.look(visit)).toMatchObject({ stage: 'returned', amends: { value: '5' } });
    // The Technician sees it, and can't enter over it.
    const [row] = (await t.worklist('status=returned')).data;
    expect(row).toMatchObject({ visitId: visit });
    expect(row?.orders[0]?.tests[0]).toMatchObject({ status: 'returned', amending: true });
    expect(answer(await t.put(test, '7', { version: 2 }))).toEqual([409, 'RESULT_RELEASED']);
    // They looked again: the same is a new version.
    expect((await t.amend(test, t.manager, { version: 2 })).json()).toMatchObject({ version: 3, stage: 'approve' }); // prettier-ignore
  });

  it.each(['approve', 'returned'] as const)(
    'withdrawn while %s: the released one stays',
    async (stage) => {
      const t = await start();
      const { visit, test } = await t.released();
      await t.amend(test, t.manager);
      if (stage === 'returned') await t.back(t.doctor, visit, test);
      expect((await t.look(visit)).stage).toBe(stage);
      expect(answer(await t.withdraw(test, t.manager))).toEqual(DONE);
      expect(await t.look(visit)).toMatchObject({
        stage: 'released',
        result: { version: 1, value: '5' },
        amends: null,
      });
      expect((await t.versions(test))[0]?.steps.at(-1)).toMatchObject({ step: 'withdraw', by: 'Test User 1' }); // prettier-ignore
      expect((await t.queue('approve')).data).toEqual([]);
      expect((await t.worklist('status=returned')).data).toEqual([]);
      // Once, and nobody approves it any more.
      expect(answer(await t.withdraw(test, t.manager))).toEqual([409, 'RESULT_STEP_CONFLICT']);
      expect(answer(await t.decide(t.doctor, visit, test, 2))).toEqual([409, 'VERSION_CONFLICT']);
      // Another one gets the next number.
      expect((await t.amend(test, t.manager, { value: '8' })).json()).toMatchObject({ version: 3 });
      expect((await t.amend(test, t.manager, { value: '8' })).json()).toMatchObject({ version: 3 });
      expect(await t.look(visit)).toMatchObject({ amends: { version: 1 }, result: { value: '8' } });
    },
  );

  it('withdraws all of an amendment that was changed on the way', async () => {
    const t = await start();
    const { visit, test } = await t.released();
    await t.amend(test, t.doctor);
    await t.amend(test, t.doctor, { version: 2, value: '7' });
    expect(answer(await t.withdraw(test, t.doctor, 2))).toEqual([409, 'VERSION_CONFLICT']);
    expect(answer(await t.withdraw(test, t.doctor, 3))).toEqual(DONE);
    expect(await t.look(visit)).toMatchObject({ stage: 'released', result: { version: 1 } });
  });

  it('can be withdrawn after the time is over, so nothing stays open', async () => {
    const t = await start();
    const { test } = await t.released();
    await t.amend(test, t.doctor);
    await t.age(31);
    expect(answer(await t.amend(test, t.doctor, { version: 2, value: '7' }))).toEqual([409, 'AMENDMENTS_CLOSED']); // prettier-ignore
    expect(answer(await t.withdraw(test, t.doctor))).toEqual(DONE);
  });

  it('a first result can’t be withdrawn', async () => {
    const t = await start();
    const visit = await t.order();
    const [test = ''] = await t.testsOf(visit);
    await t.enter(test, '5');
    expect(answer(await t.withdraw(test, t.doctor, 1))).toEqual([409, 'RESULT_STEP_CONFLICT']);
    await expect(
      as(
        t.lab,
        t.doctor,
        sql`INSERT INTO app.result_withdrawals (tenant_id, result_version_id)
                              SELECT ${t.lab}, r.id FROM app.result_versions r`,
      ),
    ).rejects.toMatchObject(broken('result_withdrawals_step'));
  });

  it('approving and withdrawing at the same moment: one of them', async () => {
    const t = await start();
    const { visit, test } = await t.released();
    await t.amend(test, t.manager);
    const [approved, withdrawn] = await Promise.all([
      t.decide(t.doctor, visit, test, 2),
      t.withdraw(test, t.manager),
    ]);
    expect([approved.statusCode, withdrawn.statusCode].sort()).toEqual([204, 409]);
    const now = await t.look(visit);
    expect(now).toMatchObject({
      stage: 'released',
      result: { value: approved.statusCode === 204 ? '6' : '5' },
    });
  });
});

describe('what the rest of the lab sees', () => {
  it('the result before is the released one, not an amendment on its way', async () => {
    const t = await start();
    const { visit, test } = await t.released({ date: '2026-01-02' });
    const later = await t.order(undefined, { date: '2026-02-02' });
    const before = async () => (await t.look(later)).previous?.value;
    await t.amend(test, t.doctor);
    expect(await before()).toBe('5');
    await t.back(t.doctor, visit, test);
    expect(await before()).toBe('5');
    await t.withdraw(test, t.doctor);
    expect(await before()).toBe('5');
    await t.amend(test, t.doctor);
    await t.decide(t.doctor, visit, test, 3);
    expect(await before()).toBe('6');
  });

  it('nobody writes who, when or a reason after the fact', async () => {
    const t = await start();
    const { test } = await t.released();
    await t.amend(test, t.doctor);
    await t.withdraw(test, t.doctor);
    for (const query of [
      sql`UPDATE app.result_versions SET amendment_reason = 'x'`,
      sql`UPDATE app.result_withdrawals SET withdrawn_at = now()`,
      sql`DELETE FROM app.result_withdrawals`,
    ]) {
      await expect(as(t.lab, t.doctor, query)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
    const [row] = await asOwner(t.lab, sql`SELECT withdrawn_by AS who FROM app.result_withdrawals`);
    expect(row?.['who']).toBe(t.doctor);
  });

  it('the database takes no reason on a first result, and no version without one after', async () => {
    const t = await start();
    const visit = await t.order();
    const [test = ''] = await t.testsOf(visit);
    const add = (version: number, reason: string | null) =>
      as(
        t.lab,
        t.doctor,
        sql`INSERT INTO app.result_versions (tenant_id, order_test_id, version_no,
            kind, result_value, numeric_value, amendment_reason)
          VALUES (${t.lab}, ${test}, ${version}, 'number', '7', 7, ${reason})`,
      );
    await expect(add(1, 'x')).rejects.toMatchObject(broken('result_versions_not_released'));
    await add(1, null);
    await t.decide(t.doctor, visit, test);
    await expect(add(2, null)).rejects.toMatchObject(broken('result_versions_released'));
  });

  it('is in the audit log, with who amended and who withdrew', async () => {
    const t = await start();
    const { test } = await t.released();
    await t.amend(test, t.manager);
    await t.withdraw(test, t.doctor);
    const events = await asOwner(
      t.lab,
      sql`SELECT entity_type AS what, actor_user_id AS who FROM audit.audit_events
           WHERE entity_type IN ('result_versions', 'result_withdrawals') ORDER BY occurred_at, id`,
    );
    expect(events).toEqual([
      { what: 'result_versions', who: t.technician },
      { what: 'result_versions', who: t.manager },
      { what: 'result_withdrawals', who: t.doctor },
    ]);
  });
});
