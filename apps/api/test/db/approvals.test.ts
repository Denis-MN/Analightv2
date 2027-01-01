// Checking, approving and sending back, against Postgres (P1-10a). REQ-SET-05,
// REQ-SET-09, REQ-LAB-06 to 08, REQ-LAB-10, REQ-LAB-15, REQ-ACC-03, REQ-ACC-10,
// REQ-ACC-16, REQ-ACC-22, REQ-ACC-23. Synthetic people only (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type {
  getApprovalPolicy,
  getBenchOverview,
  getDashboard,
  getDashboardLists,
  getWaitingApprovals,
  listApprovals,
  ResponseOf,
  RoleKey,
} from '@labflow/contracts';
import { PATIENTS_SHOWN_PER_HOUR } from '@labflow/contracts';
import { patients } from '@labflow/db';
import { asOwner, call, code, daysAgo, db, join, setUp, sign, useBench } from './bench.js';

useBench();

type Policy = ResponseOf<typeof getApprovalPolicy>;
type Queue = ResponseOf<typeof listApprovals>;
const answer = (r: LightMyRequestResponse) => [r.statusCode, r.statusCode < 300 ? null : code(r)];
const DONE = [204, null];

/** A lab with everyone, and the queue. */
async function start(mode?: 'single' | 'two_step', twoPeople = false) {
  const bench = await setUp();
  const { lab, order, testsOf, enter } = bench;
  const [admin, manager, doctor] = [
    await join(lab, 'lab_admin'),
    await join(lab, 'lab_manager'),
    await join(lab, 'pathologist'),
  ];
  await sign(lab, manager);
  await sign(lab, doctor);
  const policy = async (change: object, as = admin, mfaAge = 0) =>
    call(
      as,
      'PUT',
      `/labs/${lab}/settings/approval-policy`,
      { version: 0, mode: 'single', twoPeople: false, amendmentDays: 30, ...change },
      undefined,
      mfaAge,
    );
  if (mode) expect((await policy({ mode, twoPeople })).statusCode).toBe(200);
  const tests = (ids: readonly (string | undefined)[], version = 1) =>
    ids.map((id) => ({ id: id ?? '', version }));
  const decide = (
    as: string,
    step: 'check' | 'approve',
    visit: string,
    ids: readonly (string | undefined)[],
    { version = 1, mfaAge = 0 } = {},
  ) =>
    call(
      as,
      'POST',
      `/labs/${lab}/visits/${visit}/approvals`,
      { step, tests: tests(ids, version) },
      undefined,
      mfaAge,
    );
  const back = (as: string, visit: string, ids: readonly (string | undefined)[], version = 1) =>
    call(as, 'POST', `/labs/${lab}/visits/${visit}/returns`, {
      comment: 'Synthetic comment',
      tests: tests(ids, version),
    });
  const queue = async (as: string, status: string): Promise<Queue> => {
    const r = await call(as, 'GET', `/labs/${lab}/approvals?status=${status}`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Queue>();
  };
  /** A visit with one result. */
  const one = async (value = '5') => {
    const visit = await order();
    const [test = ''] = await testsOf(visit);
    await enter(test, value);
    return { visit, test };
  };
  const stages = async (visit: string) => (await bench.bench(visit)).tests.map((t) => t.stage);
  // prettier-ignore
  return { ...bench, admin, manager, doctor, policy, decide, back, queue, one, stages };
}

describe('One approval (REQ-SET-09, REQ-LAB-07)', () => {
  it.each(['doctor', 'manager'] as const)('the %s approves, and that releases it', async (who) => {
    const t = await start();
    const { visit, test } = await t.one();
    expect(await t.stages(visit)).toEqual(['approve']);
    expect(answer(await t.decide(t[who], 'approve', visit, [test]))).toEqual(DONE);
    expect(await t.stages(visit)).toEqual(['released']);
    const [now] = (await t.bench(visit)).tests;
    expect(now?.result?.steps).toMatchObject([
      { step: 'approve', by: 'Test User 1', comment: null },
    ]);
    // Once.
    expect(answer(await t.decide(t.doctor, 'approve', visit, [test]))).toEqual([409, 'RESULT_STEP_CONFLICT']); // prettier-ignore
  });

  it('keeps who approved as they were then, for the report (REQ-REP-03)', async () => {
    const t = await start();
    const { visit, test } = await t.one();
    await t.decide(t.doctor, 'approve', visit, [test]);
    const kept = () =>
      asOwner(
        t.lab,
        sql`SELECT a.approved_by AS who, a.approver_name AS name, a.approver_title AS title,
                   a.approver_registration_number AS number, f.uploaded_by AS signed
              FROM app.result_approvals a JOIN app.files f ON f.id = a.signature_file_id`,
      );
    const then = [
      { who: t.doctor, name: 'Test User 1', title: 'Synthetic title', number: 'TST-0001', signed: t.doctor }, // prettier-ignore
    ];
    expect(await kept()).toEqual(then);
    await asOwner(
      t.lab,
      sql`UPDATE app.memberships SET title = 'Another title', display_name = 'Test User 9'`,
    );
    expect(await kept()).toEqual(then);
  });

  it('needs a signature, a title and a registration number', async () => {
    const t = await start();
    const { visit, test } = await t.one();
    const doctor = await join(t.lab, 'pathologist');
    expect(answer(await t.decide(doctor, 'approve', visit, [test]))).toEqual([409, 'SIGNATURE_NEEDED']); // prettier-ignore
    expect(await t.stages(visit)).toEqual(['approve']);
    await sign(t.lab, doctor);
    expect(answer(await t.decide(doctor, 'approve', visit, [test]))).toEqual(DONE);
  });

  it('needs a fresh code (REQ-ACC-16)', async () => {
    const t = await start();
    const { visit, test } = await t.one();
    const r = await t.decide(t.doctor, 'approve', visit, [test], { mfaAge: 16 * 60 });
    expect(answer(r)).toEqual([401, 'MFA_REQUIRED']);
  });

  it('approves a whole visit, or none of it', async () => {
    const t = await start();
    const visit = await t.order([t.itemId, await t.addTest('TST-2')]);
    const [a, b] = await t.testsOf(visit);
    await t.enter(a, '5');
    // One has no result yet.
    expect(answer(await t.decide(t.doctor, 'approve', visit, [a, b]))).toEqual([404, 'NOT_FOUND']);
    await t.enter(b, '5');
    await t.enter(b, '6', { version: 1 });
    // The screen still shows the 5.
    expect(answer(await t.decide(t.doctor, 'approve', visit, [a, b]))).toEqual([409, 'VERSION_CONFLICT']); // prettier-ignore
    expect(await t.stages(visit)).toEqual(['approve', 'approve']);
    const both = await call(t.doctor, 'POST', `/labs/${t.lab}/visits/${visit}/approvals`, {
      step: 'approve',
      tests: [
        { id: a, version: 1 },
        { id: b, version: 2 },
      ],
    });
    expect(answer(both)).toEqual(DONE);
    expect(await t.stages(visit)).toEqual(['released', 'released']);
  });

  it('refuses a result of another visit, and the same one twice', async () => {
    const t = await start();
    const [one, two] = [await t.one(), await t.one()];
    expect(answer(await t.decide(t.doctor, 'approve', one.visit, [two.test]))).toEqual([404, 'NOT_FOUND']); // prettier-ignore
    expect(answer(await t.decide(t.doctor, 'approve', one.visit, [one.test, one.test]))).toEqual([400, 'VALIDATION_FAILED']); // prettier-ignore
  });

  it('never changes a released result (REQ-LAB-10)', async () => {
    const t = await start();
    const { visit, test } = await t.one();
    await t.decide(t.doctor, 'approve', visit, [test]);
    expect(answer(await t.put(test, '6', { version: 1 }))).toEqual([409, 'RESULT_RELEASED']);
    expect(await t.versions(test)).toHaveLength(1);
  });

  it('lets the person who entered it approve, unless the lab says no (REQ-LAB-08)', async () => {
    for (const twoPeople of [false, true]) {
      const t = await start('single', twoPeople);
      const visit = await t.order();
      const [test] = await t.testsOf(visit);
      await t.enter(test, '5', {}, t.doctor);
      const [row] = (await t.queue(t.doctor, 'approve')).data;
      expect(row?.tests[0]?.needsOther).toBe(twoPeople);
      expect(answer(await t.decide(t.doctor, 'approve', visit, [test]))).toEqual(twoPeople ? [409, 'TWO_PEOPLE_RULE'] : DONE); // prettier-ignore
      if (!twoPeople) continue;
      expect((await t.queue(t.manager, 'approve')).data[0]?.tests[0]?.needsOther).toBe(false);
      expect(answer(await t.decide(t.manager, 'approve', visit, [test]))).toEqual(DONE);
    }
  });
});

describe('Two-step (REQ-SET-09)', () => {
  it('the Lab Manager checks, then the Doctor approves', async () => {
    const t = await start('two_step');
    const { visit, test } = await t.one();
    expect(await t.stages(visit)).toEqual(['check']);
    expect(answer(await t.decide(t.doctor, 'approve', visit, [test]))).toEqual([409, 'RESULT_STEP_CONFLICT']); // prettier-ignore
    expect(answer(await t.decide(t.doctor, 'check', visit, [test]))).toEqual([403, 'FORBIDDEN']);
    expect(answer(await t.decide(t.manager, 'check', visit, [test]))).toEqual(DONE);
    expect(await t.stages(visit)).toEqual(['approve']);
    expect(answer(await t.decide(t.manager, 'approve', visit, [test]))).toEqual([403, 'FORBIDDEN']);
    expect(answer(await t.decide(t.doctor, 'approve', visit, [test]))).toEqual(DONE);
    const [now] = (await t.bench(visit)).tests;
    expect(now?.stage).toBe('released');
    expect(now?.result?.steps.map((s) => s.step)).toEqual(['check', 'approve']);
  });

  it('tells the bench how far each result is, and the queue what this person has', async () => {
    const t = await start('two_step');
    const { visit, test } = await t.one();
    const status = async () => {
      const list = await t.worklist(`status=all&from=${daysAgo(0)}&to=${daysAgo(0)}`);
      return list.data[0]?.orders[0]?.tests[0];
    };
    expect(await status()).toMatchObject({ status: 'entered', sentBack: null });
    await t.decide(t.manager, 'check', visit, [test]);
    expect(await status()).toMatchObject({ status: 'checked' });
    await t.decide(t.doctor, 'approve', visit, [test]);
    expect(await status()).toMatchObject({ status: 'released' });
    expect(await t.queue(t.doctor, 'approve')).toMatchObject({ mode: 'two_step', canSign: true });
    const other = await join(t.lab, 'pathologist');
    expect(await t.queue(other, 'approve')).toMatchObject({ canSign: false });
  });

  it('takes three people: nobody does two of the steps, whatever roles they hold', async () => {
    const t = await start('two_step');
    const both = await join(t.lab, 'lab_manager', 'pathologist');
    await sign(t.lab, both);
    const visit = await t.order();
    const [test] = await t.testsOf(visit);
    await t.enter(test, '5', {}, both);
    expect(answer(await t.decide(both, 'check', visit, [test]))).toEqual([409, 'TWO_PEOPLE_RULE']);
    await t.enter(test, '6', { version: 1 });
    expect(answer(await t.decide(both, 'check', visit, [test], { version: 2 }))).toEqual(DONE);
    expect((await t.queue(both, 'approve')).data[0]?.tests[0]?.needsOther).toBe(true);
    expect(answer(await t.decide(both, 'approve', visit, [test], { version: 2 }))).toEqual([409, 'TWO_PEOPLE_RULE']); // prettier-ignore
  });

  it('a change after the check needs a new check', async () => {
    const t = await start('two_step');
    const { visit, test } = await t.one();
    await t.decide(t.manager, 'check', visit, [test]);
    await t.enter(test, '6', { version: 1 });
    expect(await t.stages(visit)).toEqual(['check']);
  });

  it('checks without a signature: only approving signs the report', async () => {
    const t = await start('two_step');
    const { visit, test } = await t.one();
    const manager = await join(t.lab, 'lab_manager');
    expect(answer(await t.decide(manager, 'check', visit, [test]))).toEqual(DONE);
  });
});

describe('sending back (REQ-LAB-15)', () => {
  it('goes to the Technician with the comment, and needs a new version', async () => {
    const t = await start();
    const { visit, test } = await t.one();
    expect(answer(await t.back(t.doctor, visit, [test]))).toEqual(DONE);
    expect(await t.stages(visit)).toEqual(['returned']);
    const [now] = (await t.bench(visit)).tests;
    expect(now?.result).toMatchObject({
      value: '5',
      steps: [{ step: 'return', by: 'Test User 1', comment: 'Synthetic comment' }],
    });
    const list = await t.worklist('status=returned');
    expect(list.counts.returned).toBe(1);
    expect(list.data[0]?.orders[0]?.tests[0]).toMatchObject({
      status: 'returned',
      sentBack: { by: 'Test User 1', comment: 'Synthetic comment' },
    });
    // Not pending, not finished, and never what the report could show.
    expect((await t.worklist()).data).toEqual([]);
    expect((await t.worklist(`status=completed&from=${daysAgo(0)}&to=${daysAgo(0)}`)).data).toEqual([]); // prettier-ignore
    expect(answer(await t.decide(t.doctor, 'approve', visit, [test]))).toEqual([409, 'RESULT_STEP_CONFLICT']); // prettier-ignore
    expect(answer(await t.back(t.doctor, visit, [test]))).toEqual([409, 'RESULT_STEP_CONFLICT']);
    // They looked again and it was right: the same value, as a new version.
    expect(await t.enter(test, '5', { version: 1 })).toMatchObject({
      version: 2,
      stage: 'approve',
    });
    // The answer was lost, so it is sent again.
    expect(await t.enter(test, '5', { version: 1 })).toMatchObject({ version: 2 });
    expect((await t.worklist('status=returned')).data).toEqual([]);
    expect(answer(await t.decide(t.doctor, 'approve', visit, [test], { version: 2 }))).toEqual(DONE); // prettier-ignore
    expect((await t.versions(test)).map((v) => v.steps.map((s) => s.step))).toEqual([['approve'], ['return']]); // prettier-ignore
  });

  it('leaves the rest of the visit in the queue', async () => {
    const t = await start();
    const visit = await t.order([t.itemId, await t.addTest('TST-2')]);
    const [a, b] = await t.testsOf(visit);
    await t.enter(a, '20');
    await t.enter(b, '5');
    await t.back(t.manager, visit, [a]);
    const waiting = await t.queue(t.doctor, 'approve');
    expect(waiting.data).toMatchObject([{ unfinished: 1, tests: [{ id: b }] }]);
    const returned = await t.queue(t.doctor, 'returned');
    expect(returned.data).toMatchObject([{ tests: [{ id: a, flag: 'high', version: 1 }] }]);
  });

  it('is only for a step this person may do, and never for a released result', async () => {
    const t = await start('two_step');
    const { visit, test } = await t.one();
    expect(answer(await t.back(t.doctor, visit, [test]))).toEqual([403, 'FORBIDDEN']);
    await t.decide(t.manager, 'check', visit, [test]);
    expect(answer(await t.back(t.manager, visit, [test]))).toEqual([403, 'FORBIDDEN']);
    await t.decide(t.doctor, 'approve', visit, [test]);
    expect(answer(await t.back(t.doctor, visit, [test]))).toEqual([409, 'RESULT_STEP_CONFLICT']);
  });

  it('is never the result before of a later visit', async () => {
    const t = await start();
    const older = await t.one('7');
    const newer = await t.order(undefined, { date: '2026-02-02' });
    expect((await t.bench(newer)).tests[0]?.previous?.value).toBe('7');
    await t.back(t.doctor, older.visit, [older.test]);
    expect((await t.bench(newer)).tests[0]?.previous).toBeNull();
  });
});

describe('the queue (REQ-LAB-07)', () => {
  it('shows each person what waits for them, oldest first, without values', async () => {
    const t = await start();
    // Entered under One approval, so the Lab Manager may still approve it.
    const first = await t.one('5.4321');
    await t.policy({ mode: 'two_step' });
    const second = await t.one('20');
    const visits = (q: Queue) => q.data.map((v) => v.visitId);
    expect(visits(await t.queue(t.manager, 'approve'))).toEqual([first.visit]);
    expect(visits(await t.queue(t.manager, 'check'))).toEqual([second.visit]);
    expect(visits(await t.queue(t.doctor, 'check'))).toEqual([]);
    await t.decide(t.manager, 'check', second.visit, [second.test]);
    const q = await t.queue(t.doctor, 'approve');
    expect(visits(q)).toEqual([first.visit, second.visit]);
    expect(q.counts).toEqual({ check: 0, approve: 2, returned: 0, approved: 0 });
    expect(q.data[1]).toMatchObject({
      patient: { patientNumber: 'TST-0001' },
      unfinished: 0,
      tests: [{ id: second.test, name: 'Synthetic TST-1', version: 1, flag: 'high' }],
    });
    expect(JSON.stringify(q)).not.toContain('5.4321');
    expect(visits(await t.queue(t.manager, 'approve'))).toEqual([first.visit]);
    await t.decide(t.doctor, 'approve', first.visit, [first.test]);
    const today = await t.queue(t.manager, 'approved');
    expect(visits(today)).toEqual([first.visit]);
    expect(today.counts).toEqual({ check: 0, approve: 0, returned: 0, approved: 1 });
  });

  it('records every list with its count (SEC-B-15)', async () => {
    const t = await start();
    await t.one();
    await t.queue(t.doctor, 'approve');
    const looks = await asOwner(
      t.lab,
      sql`SELECT actor_user_id AS who, changes FROM audit.audit_events
           WHERE action = 'read.list_approvals'`,
    );
    expect(looks).toEqual([{ who: t.doctor, changes: { shown: 1 } }]);
  });

  it('is for approvers only: not a Lab Admin alone, nor the Technician (REQ-ACC-03)', async () => {
    const t = await start();
    const { visit, test } = await t.one();
    const cases: [RoleKey, boolean][] = [
      ['pathologist', true],
      ['lab_manager', true],
      ['lab_admin', false],
      ['lab_technician', false],
      ['auditor', false],
      ['finance_officer', false],
      ['receptionist', false],
    ];
    for (const [role, yes] of cases) {
      const user = await join(t.lab, role);
      const r = await call(user, 'GET', `/labs/${t.lab}/approvals?status=approve`);
      expect(r.statusCode, role).toBe(yes ? 200 : 403);
      if (yes) continue;
      expect((await t.decide(user, 'approve', visit, [test])).statusCode, role).toBe(403);
      expect((await t.back(user, visit, [test])).statusCode, role).toBe(403);
    }
  });
});

describe('two things at the same moment', () => {
  it('approves, or takes the new value, or sends back: never two of them', async () => {
    const t = await start();
    for (let i = 0; i < 6; i++) {
      const { visit, test } = await t.one();
      const [approved, changed, returned] = await Promise.all([
        t.decide(t.doctor, 'approve', visit, [test]),
        t.put(test, '6', { version: 1 }),
        t.back(t.manager, visit, [test]),
      ]);
      const [stage] = await t.stages(visit);
      const versions = await t.versions(test);
      // Whatever came first, an approved version is the newest one.
      if (approved.statusCode === 204) {
        expect([stage, versions.length, changed.statusCode, returned.statusCode]).toEqual(['released', 1, 409, 409]); // prettier-ignore
      } else {
        expect(stage).toBe(changed.statusCode === 200 ? 'approve' : 'returned');
        expect(versions.flatMap((v) => v.steps.map((s) => s.step))).not.toContain('approve');
      }
    }
  });

  it('lets one of two Doctors approve', async () => {
    const t = await start();
    const other = await join(t.lab, 'pathologist');
    await sign(t.lab, other);
    const visit = await t.order([t.itemId, await t.addTest('TST-2')]);
    const ids = await t.testsOf(visit);
    for (const id of ids) await t.enter(id, '5');
    const all = await Promise.all([
      t.decide(t.doctor, 'approve', visit, ids),
      t.decide(other, 'approve', visit, [...ids].reverse()),
    ]);
    expect(all.map((r) => r.statusCode).sort()).toEqual([204, 409]);
  });
});

describe('the database has the last word', () => {
  const failsWith = (constraint: string) => ({ cause: { constraint } });
  const as = (lab: string, userId: string, query: SQL) =>
    db.withTenant({ tenantId: lab, userId, requestId: 'test-app' }, (tx) => tx.execute(query));
  const approve = (test: string, step = 'approve', version = 1) =>
    sql`INSERT INTO app.result_approvals (tenant_id, result_version_id, step, approved_by,
          approver_name, approver_title, approved_at)
        SELECT r.tenant_id, r.id, ${step}, ${randomUUID()}, 'Forged Name', 'Forged', '2020-01-01'
          FROM app.result_versions r
         WHERE r.order_test_id = ${test} AND r.version_no = ${version}`;
  const giveBack = (test: string, version = 1) =>
    sql`INSERT INTO app.result_returns (tenant_id, result_version_id, comment, returned_by, returned_at)
        SELECT r.tenant_id, r.id, 'x', ${randomUUID()}, '2020-01-01' FROM app.result_versions r
         WHERE r.order_test_id = ${test} AND r.version_no = ${version}`;

  it('says who and when, whatever is sent', async () => {
    const t = await start('two_step');
    const { test } = await t.one();
    await as(t.lab, t.manager, approve(test, 'check'));
    await as(t.lab, t.doctor, giveBack(test));
    const [check] = await asOwner(
      t.lab,
      sql`SELECT approved_by AS who, approver_name AS name, approver_title AS title,
                 approved_at > now() - interval '1 minute' AS now FROM app.result_approvals`,
    );
    expect(check).toEqual({ who: t.manager, name: 'Test User 1', title: 'Synthetic title', now: true }); // prettier-ignore
    const [returned] = await asOwner(
      t.lab,
      sql`SELECT returned_by AS who, returned_at > now() - interval '1 minute' AS now
            FROM app.result_returns`,
    );
    expect(returned).toEqual({ who: t.doctor, now: true });
  });

  it('refuses a wrong step, an old version, the same person, and somebody from outside', async () => {
    const t = await start('two_step');
    const { test } = await t.one();
    await expect(as(t.lab, t.doctor, approve(test))).rejects.toMatchObject(failsWith('result_approvals_step')); // prettier-ignore
    await expect(as(t.lab, t.technician, approve(test, 'check'))).rejects.toMatchObject(failsWith('result_approvals_two_people')); // prettier-ignore
    await expect(as(t.lab, randomUUID(), approve(test, 'check'))).rejects.toMatchObject(failsWith('result_approvals_member')); // prettier-ignore
    await t.enter(test, '6', { version: 1 });
    await expect(as(t.lab, t.manager, approve(test, 'check'))).rejects.toMatchObject(failsWith('result_approvals_step')); // prettier-ignore
    await expect(as(t.lab, t.manager, giveBack(test))).rejects.toMatchObject(failsWith('result_returns_step')); // prettier-ignore
    await as(t.lab, t.manager, approve(test, 'check', 2));
    await expect(as(t.lab, t.manager, approve(test, 'approve', 2))).rejects.toMatchObject(failsWith('result_approvals_two_people')); // prettier-ignore
    await as(t.lab, t.doctor, approve(test, 'approve', 2));
    await expect(as(t.lab, t.doctor, giveBack(test, 2))).rejects.toMatchObject(failsWith('result_returns_step')); // prettier-ignore
  });

  it('keeps every step for good, and works out the stage by itself', async () => {
    const t = await start();
    const { visit, test } = await t.one();
    await as(t.lab, t.technician, sql`UPDATE app.order_tests SET stage = 'released'`);
    expect(await t.stages(visit)).toEqual(['approve']);
    await t.back(t.doctor, visit, [test]);
    await as(t.lab, t.technician, sql`UPDATE app.order_tests SET stage = 'approve'`);
    expect(await t.stages(visit)).toEqual(['returned']);
    await t.enter(test, '5', { version: 1 });
    await t.decide(t.doctor, 'approve', visit, [test], { version: 2 });
    for (const query of [
      sql`UPDATE app.result_approvals SET approver_name = 'x'`,
      sql`DELETE FROM app.result_approvals`,
      sql`UPDATE app.result_returns SET comment = 'x'`,
      sql`DELETE FROM app.result_returns`,
    ]) {
      await expect(as(t.lab, t.doctor, query)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });

  it("copies the lab's steps onto the version, whatever is sent", async () => {
    const t = await start('two_step');
    const { test } = await t.one();
    await as(
      t.lab,
      t.technician,
      sql`INSERT INTO app.result_versions (tenant_id, order_test_id, version_no, kind,
            result_value, numeric_value, approval_mode, two_people)
          VALUES (${t.lab}, ${test}, 2, 'number', '6', 6, 'single', false)`,
    );
    const kept = await asOwner(
      t.lab,
      sql`SELECT DISTINCT approval_mode AS mode, two_people FROM app.result_versions`,
    );
    expect(kept).toEqual([{ mode: 'two_step', two_people: true }]);
  });
});

describe('Settings, Result approval (REQ-SET-05, REQ-SET-09)', () => {
  const read = async (lab: string, as: string): Promise<Policy> =>
    (await call(as, 'GET', `/labs/${lab}/settings/approval-policy`)).json<Policy>();

  it('starts as One approval, and remembers what it changed from', async () => {
    const t = await start();
    expect(await read(t.lab, t.admin)).toEqual({
      mode: 'single',
      twoPeople: false,
      amendmentDays: 30,
      labManagerOn: true,
      doctor: null,
      fellBack: false,
      modeBefore: null,
      version: 0,
      changedAt: null,
      changedBy: null,
    });
    const saved = await t.policy({ mode: 'two_step', amendmentDays: 14 });
    expect(saved.json()).toMatchObject({ mode: 'two_step', amendmentDays: 14, modeBefore: 'single', version: 1, changedBy: 'Test User 1' }); // prettier-ignore
    expect((await t.policy({ mode: 'two_step', version: 1 })).json()).toMatchObject({ modeBefore: null, amendmentDays: 30, version: 2 }); // prettier-ignore
    expect(code(await t.policy({ version: 1 }))).toBe('VERSION_CONFLICT');
    const log = await asOwner(
      t.lab,
      sql`SELECT changes->'approval_mode' AS mode FROM audit.audit_events
           WHERE entity_type = 'lab_approval_settings' ORDER BY seq LIMIT 1`,
    );
    expect(log).toEqual([{ mode: [null, 'two_step'] }]);
  });

  it('is for a Lab Admin with a fresh code, and takes sensible values', async () => {
    const t = await start();
    expect(answer(await t.policy({}, t.doctor))).toEqual([403, 'FORBIDDEN']);
    expect(answer(await t.policy({}, t.manager))).toEqual([403, 'FORBIDDEN']);
    expect(answer(await t.policy({}, t.admin, 16 * 60))).toEqual([401, 'MFA_REQUIRED']);
    for (const wrong of [{ mode: 'nobody' }, { amendmentDays: 0 }, { amendmentDays: 366 }]) {
      expect(answer(await t.policy(wrong))).toEqual([400, 'VALIDATION_FAILED']);
    }
  });

  it('counts for results entered after it. The others keep their steps', async () => {
    const t = await start('two_step');
    const before = await t.one();
    await t.policy({ mode: 'single', version: 1 });
    const after = await t.one();
    expect([await t.stages(before.visit), await t.stages(after.visit)]).toEqual([['check'], ['approve']]); // prettier-ignore
    expect(answer(await t.decide(t.manager, 'approve', after.visit, [after.test]))).toEqual(DONE);
    await t.decide(t.manager, 'check', before.visit, [before.test]);
    expect(answer(await t.decide(t.manager, 'approve', before.visit, [before.test]))).toEqual([403, 'FORBIDDEN']); // prettier-ignore
  });

  it('Two-step and a lab without Lab Manager refuse each other (REQ-ACC-22)', async () => {
    const t = await setUp();
    const admin = await join(t.lab, 'lab_admin');
    const roles = (version: number, labManagerOn: boolean) =>
      call(admin, 'PUT', `/labs/${t.lab}/settings/roles`, {
        version,
        labManagerOn,
        labManagerName: null,
        doctorName: null,
      });
    const policy = (version: number, mode: string) =>
      call(admin, 'PUT', `/labs/${t.lab}/settings/approval-policy`, {
        version,
        mode,
        twoPeople: false,
        amendmentDays: 30,
      });
    expect(answer(await roles(0, false))).toEqual([200, null]);
    expect(answer(await policy(0, 'two_step'))).toEqual([409, 'LAB_MANAGER_OFF']);
    expect((await read(t.lab, admin)).labManagerOn).toBe(false);
    expect(answer(await roles(1, true))).toEqual([200, null]);
    expect(answer(await policy(0, 'two_step'))).toEqual([200, null]);
    expect(answer(await roles(2, false))).toEqual([409, 'LAB_MANAGER_CHECKS']);
    // Left Two-step, but a result still waits for its check.
    const visit = await t.order();
    const [test] = await t.testsOf(visit);
    await t.enter(test, '5');
    expect(answer(await policy(1, 'single'))).toEqual([200, null]);
    expect(answer(await roles(2, false))).toEqual([409, 'LAB_MANAGER_CHECKS']);
    await t.enter(test, '6', { version: 1 });
    expect(answer(await roles(2, false))).toEqual([200, null]);
  });

  it('lets only one of the two happen at the same moment', async () => {
    for (let i = 0; i < 4; i++) {
      const lab = (await setUp()).lab;
      const admin = await join(lab, 'lab_admin');
      const both = await Promise.all([
        call(admin, 'PUT', `/labs/${lab}/settings/roles`, { version: 0, labManagerOn: false, labManagerName: null, doctorName: null }), // prettier-ignore
        call(admin, 'PUT', `/labs/${lab}/settings/approval-policy`, { version: 0, mode: 'two_step', twoPeople: false, amendmentDays: 30 }), // prettier-ignore
      ]);
      expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    }
  });

  it('in Two-step, warns before losing the last one for either step (REQ-ACC-10)', async () => {
    const t = await start('two_step');
    const [m] = await asOwner(t.lab, sql`SELECT id FROM app.memberships WHERE user_id = ${t.manager}`); // prettier-ignore
    const url = `/labs/${t.lab}/members/${String(m?.['id'])}/suspend`;
    // The Doctor is still there, but can't check.
    expect(answer(await call(t.admin, 'POST', url, {}))).toEqual([409, 'LAST_APPROVER']);
    expect((await call(t.admin, 'POST', url, { confirmLastApprover: true })).statusCode).toBe(200);
  });
});

describe('the dashboard (P1-15b, REQ-DSH-01, REQ-DSH-03)', () => {
  const answerOf = async <T>(as: string, url: string): Promise<T> => {
    const r = await call(as, 'GET', url);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<T>();
  };
  async function opened(mode?: 'single' | 'two_step') {
    const t = await start(mode);
    const at = (path: string) => `/labs/${t.lab}/analytics/${path}`;
    return {
      ...t,
      at,
      today: (as: string) => answerOf<ResponseOf<typeof getDashboard>>(as, at('dashboard')),
      work: (as: string) => answerOf<ResponseOf<typeof getBenchOverview>>(as, at('bench')),
    };
  }

  it('counts today at the front desk, and nobody by name', async () => {
    const t = await opened();
    expect(await t.today(t.desk)).toMatchObject({
      today: daysAgo(0),
      started: false,
      patients: { today: 0, new: 0 },
      unpaid: { owed: '0.00', invoices: 0 },
      bookings: 0,
      cash: '0.00',
    });
    const old = await t.addPatient('TST-0002');
    const rules = (on: SQL) => asOwner(t.lab, sql`ALTER TABLE app.patients ${on} TRIGGER USER`);
    await rules(sql`DISABLE`);
    try {
      await asOwner(t.lab, sql`UPDATE app.patients SET registered_at = now() - interval '2 days' WHERE id = ${old}`); // prettier-ignore
    } finally {
      await rules(sql`ENABLE`);
    }
    await t.order();
    await t.order();
    await t.order([t.itemId], { patient: old });
    const before = await t.order([t.itemId], { patient: await t.addPatient('TST-0003') });
    await asOwner(t.lab, sql`UPDATE app.visits SET opened_at = opened_at - interval '1 day' WHERE id = ${before}`); // prettier-ignore
    const booked: string[] = [];
    for (const when of ['0 days', '0 days', '1 day']) {
      const [b] = await asOwner(
        t.lab,
        sql`INSERT INTO app.bookings (tenant_id, patient_id, scheduled_at, notes, booked_by)
            VALUES (${t.lab}, ${old}, now() + ${when}::interval, 'Synthetic note', ${t.desk})
            RETURNING id`,
      );
      booked.push(String(b?.['id']));
    }
    await asOwner(t.lab, sql`UPDATE app.bookings SET status = 'cancelled', cancelled_at = now(), cancelled_by = ${t.desk}, cancel_reason = 'Synthetic reason' WHERE id = ${booked[0] ?? ''}`); // prettier-ignore
    const [invoice] = await asOwner(t.lab, sql`SELECT id FROM app.invoices LIMIT 1`);
    const paid = await call(t.desk, 'POST', `/labs/${t.lab}/invoices/${String(invoice?.['id'])}/payments`, { amount: '30', method: 'cash', reference: null, paidOn: daysAgo(0) }, `test-key-${randomUUID()}`); // prettier-ignore
    expect(paid.statusCode, paid.body).toBe(201);

    const now = await t.today(t.desk);
    expect(now).toMatchObject({
      started: true,
      patients: { today: 2, new: 1 },
      unpaid: { owed: '370.00', invoices: 4 },
      bookings: 1,
      cash: '30.00',
    });
    expect(now.hour).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(now)).not.toContain('Test Patient');
  });

  it('leaves out what a person may not see, and keeps the bench from the front desk', async () => {
    const t = await opened();
    // A Technician takes no money. Nobody at the front desk or in Finance sees the bench.
    expect(await t.today(t.technician)).toMatchObject({ cash: null, bookings: 0 });
    const finance = await join(t.lab, 'finance_officer');
    for (const person of [t.desk, finance]) {
      expect(answer(await call(person, 'GET', t.at('bench')))).toEqual([403, 'FORBIDDEN']);
    }
    const other = await start();
    for (const path of ['dashboard', 'bench']) {
      expect((await call(other.admin, 'GET', t.at(path))).statusCode).toBe(404);
    }
  });

  it('counts the bench, and what waits for an approval as the queue does', async () => {
    const t = await opened();
    const first = await t.one('5');
    await t.one('12');
    await t.order();
    const back = await t.one('5');
    await t.back(t.doctor, back.visit, [back.test]);
    const now = await t.work(t.doctor);
    expect(now.tests).toEqual({ today: 4, waiting: 2 });
    expect(now.approval).toEqual({ visits: 2, abnormal: 1 });
    expect(now.approval?.visits).toBe((await t.queue(t.doctor, 'approve')).counts.approve);
    // Only who approves has the count.
    expect((await t.work(t.technician)).approval).toBeNull();

    await t.decide(t.doctor, 'approve', first.visit, [first.test]);
    const then = await t.work(t.doctor);
    expect(then.approval).toEqual({ visits: 1, abnormal: 1 });
    expect(then.days).toHaveLength(90);
    expect(then.days[0]).toEqual({ date: daysAgo(89), released: 0 });
    expect(then.days[89]).toEqual({ date: daysAgo(0), released: 1 });
  });

  it('counts a result once in a lab with two steps', async () => {
    const t = await opened('two_step');
    const { visit, test } = await t.one();
    expect((await t.work(t.doctor)).approval).toEqual({ visits: 0, abnormal: 0 });
    await t.decide(t.manager, 'check', visit, [test]);
    expect((await t.work(t.doctor)).approval).toEqual({ visits: 1, abnormal: 0 });
    await t.decide(t.doctor, 'approve', visit, [test]);
    expect((await t.work(t.doctor)).days[89]?.released).toBe(1);
  });

  const shown = (bench: { lab: string }, who: string) =>
    asOwner(
      bench.lab,
      sql`SELECT changes FROM audit.audit_events
           WHERE action = 'read.dashboard' AND entity_id = ${bench.lab} AND actor_user_id = ${who}
           ORDER BY id`,
    ).then((found) => found.map((e) => e['changes']));

  it('lists the three that wait longest, in the order of the queue', async () => {
    const t = await opened();
    const visits: string[] = [];
    for (const value of ['5', '12', '5', '5']) visits.push((await t.one(value)).visit);
    const list = await answerOf<ResponseOf<typeof getWaitingApprovals>>(t.doctor, t.at('bench/approvals')); // prettier-ignore
    const queue = (await t.queue(t.doctor, 'approve')).data.slice(0, 3);
    expect(list.data.map((v) => [v.visitId, v.since, v.patient.id, v.tests])).toEqual(
      queue.map((v) => [v.visitId, v.since, v.patient.id, v.tests.map((x) => x.name)]),
    );
    expect(list.data.map((v) => v.visitId)).toEqual(visits.slice(0, 3));
    expect(list.data.map((v) => v.abnormal)).toEqual([false, true, false]);
    expect(await shown(t, t.doctor)).toEqual([{ approvals: 3, shown: 3 }]);
    for (const person of [t.technician, t.admin, t.desk]) {
      expect(answer(await call(person, 'GET', t.at('bench/approvals')))).toEqual([403, 'FORBIDDEN']); // prettier-ignore
    }
  });

  it('lists who owes, who is expected and what went out, each by its own permission', async () => {
    const t = await opened();
    const lists = (as: string) =>
      answerOf<ResponseOf<typeof getDashboardLists>>(as, t.at('dashboard/lists'));
    const nobody = { total: 0, data: [] };
    expect(await lists(t.desk)).toEqual({ reports: null, balances: nobody, bookings: nobody });

    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'active' WHERE id = ${t.lab}`);
    const first = await t.one('12');
    await t.decide(t.doctor, 'approve', first.visit, [first.test]);
    const old = await t.order();
    await asOwner(t.lab, sql`UPDATE app.visits SET opened_at = opened_at - interval '1 day' WHERE id = ${old}`); // prettier-ignore
    for (let n = 0; n < 5; n += 1) await t.order();
    const [patient] = await asOwner(t.lab, sql`SELECT id FROM app.patients LIMIT 1`);
    for (const when of ['0 days', '1 day']) {
      await asOwner(
        t.lab,
        sql`INSERT INTO app.bookings (tenant_id, patient_id, scheduled_at, notes, booked_by)
            VALUES (${t.lab}, ${String(patient?.['id'])}, now() + ${when}::interval, 'Synthetic note', ${t.desk})`,
      );
    }

    const desk = await lists(t.desk);
    expect(desk.reports).toBeNull();
    // Five of the six visits of today. Yesterday's is not one of them.
    expect([desk.balances?.total, desk.balances?.data.length]).toEqual([6, 5]);
    expect(desk.balances?.data[0]).toMatchObject({ patient: { id: patient?.['id'] }, balance: '100.00' }); // prettier-ignore
    expect(desk.bookings).toMatchObject({ total: 1, data: [{ tests: [] }] });
    // Who paid leaves the list.
    const [owes] = desk.balances?.data ?? [];
    const paid = await call(t.desk, 'POST', `/labs/${t.lab}/invoices/${String(owes?.invoiceId)}/payments`, { amount: '100', method: 'cash', reference: null, paidOn: daysAgo(0) }, `test-key-${randomUUID()}`); // prettier-ignore
    expect(paid.statusCode, paid.body).toBe(201);
    const then = (await lists(t.desk)).balances;
    expect(then?.total).toBe(5);
    expect(then?.data.map((r) => r.invoiceId)).not.toContain(owes?.invoiceId);

    const doctor = await lists(t.doctor);
    expect(doctor.balances).toBeNull();
    expect(doctor.reports).toHaveLength(1);
    expect(doctor.reports?.[0]).toMatchObject({ visitId: first.visit, patient: { id: patient?.['id'] } }); // prettier-ignore
    expect(doctor.reports?.[0]?.tests).toHaveLength(1);

    // How many, and no name or value in the record.
    expect(await shown(t, t.desk)).toEqual([
      { balances: 0, bookings: 0, shown: 0 },
      { balances: 5, bookings: 1, shown: 6 },
      { balances: 5, bookings: 1, shown: 6 },
    ]);
    expect(await shown(t, t.doctor)).toEqual([{ bookings: 1, reports: 1, shown: 2 }]);
    const other = await start();
    for (const path of ['dashboard/lists', 'bench/approvals']) {
      expect((await call(other.doctor, 'GET', t.at(path))).statusCode).toBe(404);
    }
  });

  it('counts the rows toward the hourly limit (SEC-C-71)', async () => {
    const t = await opened();
    await t.one();
    await db.withTenant({ tenantId: t.lab, userId: t.doctor, requestId: 'test' }, (tx) =>
      patients.recordReportSearch(tx, t.lab, PATIENTS_SHOWN_PER_HOUR - 1, 5000),
    );
    expect((await call(t.doctor, 'GET', t.at('bench/approvals'))).statusCode).toBe(200);
    for (const path of ['dashboard/lists', 'bench/approvals']) {
      expect(answer(await call(t.doctor, 'GET', t.at(path)))).toEqual([429, 'PATIENT_SEARCH_LIMIT']); // prettier-ignore
    }
    // The counts name nobody, so they stay.
    expect((await call(t.doctor, 'GET', t.at('bench'))).statusCode).toBe(200);
  });
});
