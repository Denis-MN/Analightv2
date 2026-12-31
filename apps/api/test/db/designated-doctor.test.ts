// "No separate approval" and the designated Doctor, against Postgres (P1-10c).
// REQ-LAB-09, REQ-SET-09, REQ-LAB-10, REQ-ACC-10, REQ-ACC-16, D-33, SEC-B-09. Synthetic
// people only (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { getApprovalPolicy, getMyResponsibility, labContext, ResponseOf } from '@labflow/contracts'; // prettier-ignore
import { asOwner, call, code, daysAgo, db, identity, join, setUp, sign, useBench } from './bench.js'; // prettier-ignore

useBench();

type Policy = ResponseOf<typeof getApprovalPolicy>;
const answer = (r: LightMyRequestResponse) => [r.statusCode, r.statusCode < 300 ? null : code(r)];
const DONE = [204, null];
const STALE = 16 * 60;

async function start() {
  const from = identity.email.sent.length;
  const bench = await setUp();
  const { lab, order, testsOf, enter, technician } = bench;
  const [admin, doctor] = [await join(lab, 'lab_admin'), await join(lab, 'pathologist')];
  await sign(lab, doctor);
  const memberOf = async (user: string) =>
    String((await asOwner(lab, sql`SELECT id FROM app.memberships WHERE user_id = ${user}`))[0]?.['id']); // prettier-ignore
  const ask = (path: string, as: string, method: 'GET' | 'PUT' | 'POST', body?: object, age = 0) =>
    call(as, method, `/labs/${lab}/${path}`, body, undefined, age);
  const policy = async () => (await ask('settings/approval-policy', admin, 'GET')).json<Policy>();
  const save = async (mode: string, more: object = {}, as = admin) =>
    ask('settings/approval-policy', as, 'PUT', {
      version: (await policy()).version,
      mode,
      twoPeople: false,
      amendmentDays: 30,
      ...more,
    });
  const choose = async (user: string, as = admin, age = 0) =>
    ask('settings/approval-policy/designated-doctor', as, 'PUT', { membershipId: await memberOf(user) }, age); // prettier-ignore
  const optIn = (as = doctor, age = 0) =>
    ask('me/designated-doctor/opt-in', as, 'POST', { accept: true }, age);
  const withdraw = (as = doctor, age = STALE) =>
    ask('me/designated-doctor/withdraw', as, 'POST', undefined, age);
  const mine = async (as = doctor) =>
    (await ask('me/designated-doctor', as, 'GET')).json<ResponseOf<typeof getMyResponsibility>>();
  const context = async (as: string) =>
    (await ask('context', as, 'GET')).json<ResponseOf<typeof labContext>>();
  const release = (visit: string, ids: readonly string[], as = technician, version = 1) =>
    ask(`visits/${visit}/releases`, as, 'POST', { tests: ids.map((id) => ({ id, version })) }, STALE); // prettier-ignore
  /** In the mode, with a Doctor. */
  const turnOn = async () => {
    expect(answer(await choose(doctor))).toEqual([200, null]);
    expect(answer(await optIn())).toEqual([200, null]);
    expect(answer(await save('none'))).toEqual([200, null]);
  };
  const one = async (value = '5') => {
    const visit = await order();
    const [test = ''] = await testsOf(visit);
    await enter(test, value);
    return { visit, test };
  };
  const stages = async (visit: string) => (await bench.bench(visit)).tests.map((t) => t.stage);
  const approve = (visit: string, id: string, as = doctor) =>
    ask(`visits/${visit}/approvals`, as, 'POST', { step: 'approve', tests: [{ id, version: 1 }] });
  const mail = () => identity.email.sent.slice(from);
  // prettier-ignore
  return { ...bench, admin, doctor, memberOf, ask, policy, save, choose, optIn, withdraw, mine, context, release, turnOn, one, stages, approve, mail };
}

describe('the opt-in is the Doctor’s own (REQ-LAB-09, D-33)', () => {
  it('nobody turns the mode on before the Doctor says yes', async () => {
    const t = await start();
    expect((await t.policy()).doctor).toBeNull();
    expect(answer(await t.save('none'))).toEqual([409, 'DOCTOR_NEEDED']);
    await t.choose(t.doctor);
    expect((await t.policy()).doctor).toMatchObject({ status: 'asked', ready: true, canRemind: false }); // prettier-ignore
    expect(answer(await t.save('none'))).toEqual([409, 'DOCTOR_NEEDED']);
    expect(await t.mine()).toMatchObject({ status: 'asked', ready: true, inUse: false });
    expect(answer(await t.optIn())).toEqual([200, null]);
    expect(await t.mine()).toMatchObject({ status: 'opted_in', inUse: false });
    // Saying yes changes nothing by itself.
    expect(await t.policy()).toMatchObject({ mode: 'single', doctor: { status: 'opted_in' } });
    expect(answer(await t.save('none'))).toEqual([200, null]);
    expect(await t.mine()).toMatchObject({ inUse: true });
  });

  it('nobody can say yes for them: not a Lab Admin, not another Doctor', async () => {
    const t = await start();
    const other = await join(t.lab, 'pathologist');
    await sign(t.lab, other);
    await t.choose(t.doctor);
    expect(answer(await t.optIn(t.admin))).toEqual([403, 'FORBIDDEN']);
    expect(answer(await t.optIn(other))).toEqual([409, 'DOCTOR_NOT_ASKED']);
    expect(answer(await t.withdraw(other))).toEqual([409, 'DOCTOR_NOT_ASKED']);
    expect(await t.mine(other)).toMatchObject({ status: 'none' });
    // Not in the database either.
    await expect(
      db.withTenant({ tenantId: t.lab, userId: t.admin, requestId: 'test' }, (tx) =>
        tx.execute(sql`UPDATE app.designated_doctors SET opted_in_at = now()`),
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'designated_doctors_own' } });
    await expect(
      db.withTenant({ tenantId: t.lab, userId: t.admin, requestId: 'test' }, (tx) =>
        tx.execute(
          sql`INSERT INTO app.lab_approval_settings (tenant_id, approval_mode, updated_by)
              VALUES (${t.lab}, 'none', ${t.admin})`,
        ),
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'lab_approval_settings_doctor' } });
  });

  it('an opt-in can’t be written with the question', async () => {
    const t = await start();
    const member = await t.memberOf(t.doctor);
    await db.withTenant({ tenantId: t.lab, userId: t.admin, requestId: 'test' }, (tx) =>
      tx.execute(
        sql`INSERT INTO app.designated_doctors (tenant_id, membership_id, opted_in_at)
            VALUES (${t.lab}, ${member}, now())`,
      ),
    );
    expect((await t.policy()).doctor?.status).toBe('asked');
  });

  it('needs a fresh code to choose and to accept, and none to withdraw (REQ-ACC-16)', async () => {
    const t = await start();
    expect(answer(await t.choose(t.doctor, t.admin, STALE))).toEqual([401, 'MFA_REQUIRED']);
    await t.choose(t.doctor);
    expect(answer(await t.optIn(t.doctor, STALE))).toEqual([401, 'MFA_REQUIRED']);
    await t.optIn();
    expect(answer(await t.withdraw())).toEqual([200, null]);
  });

  it('needs the tick, and a signature, a title and a registration number', async () => {
    const t = await start();
    const doctor = await join(t.lab, 'pathologist');
    await t.choose(doctor);
    expect((await t.policy()).doctor).toMatchObject({ ready: false });
    expect(answer(await t.ask('me/designated-doctor/opt-in', doctor, 'POST', { accept: false }))).toEqual([400, 'VALIDATION_FAILED']); // prettier-ignore
    expect(answer(await t.optIn(doctor))).toEqual([409, 'SIGNATURE_NEEDED']);
    await sign(t.lab, doctor);
    expect(answer(await t.optIn(doctor))).toEqual([200, null]);
  });

  it('only a Doctor of this lab can be chosen, by who may change the policy', async () => {
    const t = await start();
    expect(answer(await t.choose(t.doctor, t.doctor))).toEqual([403, 'FORBIDDEN']);
    expect(answer(await t.choose(t.technician))).toEqual([400, 'VALIDATION_FAILED']);
    const elsewhere = await start();
    const path = 'settings/approval-policy/designated-doctor';
    for (const membershipId of [await elsewhere.memberOf(elsewhere.doctor), randomUUID()]) {
      expect(answer(await t.ask(path, t.admin, 'PUT', { membershipId }))).toEqual([404, 'NOT_FOUND']); // prettier-ignore
    }
    expect((await t.policy()).doctor).toBeNull();
  });

  it('emails the Doctor, and reminds once a day', async () => {
    const t = await start();
    await t.choose(t.doctor);
    expect(answer(await t.choose(t.doctor))).toEqual([409, 'DOCTOR_REMINDED']);
    // Choosing another and coming back doesn't get around it.
    const other = await join(t.lab, 'pathologist');
    await t.choose(other);
    await t.choose(t.doctor);
    const asked = () =>
      t.mail().filter((m) => m.kind === 'designated_doctor_asked').map((m) => 'reminder' in m && m.reminder); // prettier-ignore
    expect(asked()).toEqual([false, false]);
    // The trigger keeps what was asked, so the clock is turned back without it.
    await asOwner(t.lab, sql`ALTER TABLE app.designated_doctors DISABLE TRIGGER USER`);
    try {
      await asOwner(
        t.lab,
        sql`UPDATE app.designated_doctors SET asked_at = now() - interval '25 hours'`,
      );
    } finally {
      await asOwner(t.lab, sql`ALTER TABLE app.designated_doctors ENABLE TRIGGER USER`);
    }
    expect((await t.policy()).doctor?.canRemind).toBe(true);
    expect(answer(await t.choose(t.doctor))).toEqual([200, null]);
    expect(asked()).toEqual([false, false, true]);
  });
});

describe('releasing (REQ-LAB-09)', () => {
  it('issues the report in the Doctor’s name, with who released it (REQ-REP-03)', async () => {
    const t = await start();
    await t.turnOn();
    const { visit, test } = await t.one();
    expect(answer(await t.release(visit, [test]))).toEqual(DONE);
    const [version] = await asOwner(t.lab, sql`SELECT v.snapshot FROM app.report_versions v`);
    expect(version?.['snapshot']).toMatchObject({
      tests: [
        {
          enteredBy: { id: t.technician },
          approvedBy: {
            step: 'released',
            name: 'Test User 1',
            title: 'Synthetic title',
            registrationNumber: 'TST-0001',
            signatureFileId: expect.any(String) as string,
            checkedBy: null,
          },
        },
      ],
    });
  });

  it('the Technician releases, and the Doctor is kept as they were then', async () => {
    const t = await start();
    await t.turnOn();
    // Said before the first result, so the page can say it after the last.
    expect((await t.bench(await t.order())).doctor).toBe('Test User 1');
    const { visit, test } = await t.one();
    expect(await t.stages(visit)).toEqual(['release']);
    expect((await t.worklist()).data.map((v) => v.orders[0]?.tests[0]?.status)).toEqual([
      'pending',
      'to_release',
    ]);
    expect(answer(await t.release(visit, [test]))).toEqual(DONE);
    expect(await t.stages(visit)).toEqual(['released']);
    const [now] = (await t.bench(visit)).tests;
    expect(now?.result?.steps).toMatchObject([{ step: 'release', doctor: 'Test User 1' }]);
    expect((await t.worklist()).data).toHaveLength(1);
    const kept = () =>
      asOwner(
        t.lab,
        sql`SELECT a.approved_by AS by, a.doctor_name AS name, a.doctor_title AS title,
                   a.doctor_registration_number AS number, f.uploaded_by AS signed
              FROM app.result_approvals a JOIN app.files f ON f.id = a.doctor_signature_file_id`,
      );
    const then = [{ by: t.technician, name: 'Test User 1', title: 'Synthetic title', number: 'TST-0001', signed: t.doctor }]; // prettier-ignore
    expect(await kept()).toEqual(then);
    await asOwner(t.lab, sql`UPDATE app.memberships SET display_name = 'Test User 9', title = 'y'`);
    await t.withdraw();
    expect(await kept()).toEqual(then);
    // Released stays released.
    expect(await t.stages(visit)).toEqual(['released']);
    expect(answer(await t.put(test, '6', { version: 1 }))).toEqual([409, 'RESULT_RELEASED']);
  });

  it('is in the audit log, with the Doctor', async () => {
    const t = await start();
    await t.turnOn();
    const { visit, test } = await t.one();
    await t.release(visit, [test]);
    const events = await asOwner(
      t.lab,
      sql`SELECT e.actor_user_id AS who, e.changes::text AS changes FROM audit.audit_events e
           WHERE e.entity_type LIKE '%result_approval%'`,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.['who']).toBe(t.technician);
    const [doctor] = await asOwner(t.lab, sql`SELECT id FROM app.designated_doctors`);
    expect(events[0]?.['changes']).toContain(String(doctor?.['id']));
  });

  it('releases all of it or nothing, and only what was on the screen', async () => {
    const t = await start();
    await t.turnOn();
    const visit = await t.order([t.itemId, await t.addTest('TST-2')]);
    const [a = '', b = ''] = await t.testsOf(visit);
    await t.enter(a, '5');
    expect(answer(await t.release(visit, [a, b]))).toEqual([404, 'NOT_FOUND']);
    await t.enter(b, '5');
    await t.enter(b, '6', { version: 1 });
    expect(answer(await t.release(visit, [a, b]))).toEqual([409, 'VERSION_CONFLICT']);
    expect(await t.stages(visit)).toEqual(['release', 'release']);
    const other = await t.one();
    expect(answer(await t.release(visit, [other.test]))).toEqual([404, 'NOT_FOUND']);
    expect(answer(await t.release(visit, [a]))).toEqual(DONE);
    expect(answer(await t.release(visit, [a]))).toEqual([409, 'RESULT_STEP_CONFLICT']);
  });

  it('is for whoever enters results, and never in another mode', async () => {
    const t = await start();
    const before = await t.one();
    expect(answer(await t.release(before.visit, [before.test]))).toEqual([409, 'RESULT_STEP_CONFLICT']); // prettier-ignore
    await t.turnOn();
    // Entered under One approval, so it still waits for that.
    expect(await t.stages(before.visit)).toEqual(['approve']);
    expect(answer(await t.release(before.visit, [before.test]))).toEqual([409, 'RESULT_STEP_CONFLICT']); // prettier-ignore
    expect((await t.context(t.doctor)).approvalsOff).toBe(false);
    expect(answer(await t.approve(before.visit, before.test))).toEqual(DONE);
    expect((await t.context(t.doctor)).approvalsOff).toBe(true);
    const { visit, test } = await t.one();
    for (const as of [t.desk, await join(t.lab, 'auditor')]) {
      expect(answer(await t.release(visit, [test], as))).toEqual([403, 'FORBIDDEN']);
    }
    // Nobody approves or sends back what only has to be released.
    expect(answer(await t.approve(visit, test))).toEqual([409, 'RESULT_STEP_CONFLICT']);
  });

  it('an approval never carries a designated Doctor', async () => {
    const t = await start();
    const { visit } = await t.one();
    const as = { tenantId: t.lab, userId: t.doctor, requestId: 'test' };
    await expect(
      db.withTenant(as, (tx) =>
        tx.execute(
          sql`INSERT INTO app.result_approvals (tenant_id, result_version_id, step, doctor_name)
              SELECT ${t.lab}, r.id, 'approve', 'Test User 9' FROM app.result_versions r`,
        ),
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'result_approvals_no_doctor' } });
    expect(await t.stages(visit)).toEqual(['approve']);
  });

  it('stops when the Doctor has nothing to sign with', async () => {
    const t = await start();
    await t.turnOn();
    const { visit, test } = await t.one();
    await db.withTenant({ tenantId: t.lab, userId: t.doctor, requestId: 'test' }, (tx) =>
      tx.execute(sql`UPDATE app.memberships SET signature_file_id = NULL
                      WHERE user_id = ${t.doctor}`),
    );
    expect(answer(await t.release(visit, [test]))).toEqual([409, 'DOCTOR_NOT_READY']);
    expect(await t.stages(visit)).toEqual(['release']);
    expect((await t.policy()).doctor?.ready).toBe(false);
  });

  it('isn’t finished work on the bench until it is released', async () => {
    const t = await start();
    await t.turnOn();
    const { visit, test } = await t.one();
    const done = async () => {
      const list = await t.worklist(`status=completed&from=${daysAgo(0)}&to=${daysAgo(0)}`);
      return [list.counts.pending, list.counts.completedToday, list.data.length];
    };
    expect(await done()).toEqual([1, 0, 0]);
    await t.release(visit, [test]);
    expect(await done()).toEqual([0, 1, 1]);
  });
});

describe('when it ends (REQ-LAB-09)', () => {
  it('the Doctor withdraws: One approval at once, and what waits needs an approval', async () => {
    const t = await start();
    await t.turnOn();
    const second = await join(t.lab, 'lab_admin');
    const { visit, test } = await t.one();
    expect((await t.context(t.admin)).lostDoctor).toBeNull();
    expect(answer(await t.withdraw())).toEqual([200, null]);
    expect(await t.policy()).toMatchObject({ mode: 'single', modeBefore: 'none', fellBack: true, doctor: { status: 'ended', reason: 'withdrew' } }); // prettier-ignore
    expect(await t.stages(visit)).toEqual(['approve']);
    expect(answer(await t.release(visit, [test]))).toEqual([409, 'RESULT_STEP_CONFLICT']);
    expect((await t.one()).visit).not.toBe(visit);
    expect(answer(await t.approve(visit, test))).toEqual(DONE);
    const told = t.mail().filter((m) => m.kind === 'designated_doctor_changed' && m.change === 'withdrew'); // prettier-ignore
    expect(told).toMatchObject([{ fellBack: true }, { fellBack: true }]);
    expect(told).toHaveLength(2);
    // The Lab Admins see it on every page, others don't.
    expect((await t.context(second)).lostDoctor).toBe('Test User 1');
    expect((await t.context(t.technician)).lostDoctor).toBeNull();
    // Until somebody deals with it.
    await t.save('single');
    expect((await t.context(second)).lostDoctor).toBeNull();
    // Back again only with a new yes.
    expect(answer(await t.save('none'))).toEqual([409, 'DOCTOR_NEEDED']);
    expect(answer(await t.optIn())).toEqual([409, 'DOCTOR_NOT_ASKED']);
    expect(answer(await t.choose(t.doctor))).toEqual([200, null]);
    expect(answer(await t.optIn())).toEqual([200, null]);
  });

  it('a result entered under one yes is never released under the next', async () => {
    const t = await start();
    await t.turnOn();
    const { visit, test } = await t.one();
    await t.withdraw();
    await t.choose(t.doctor);
    await t.optIn();
    await t.save('none');
    expect(await t.stages(visit)).toEqual(['approve']);
    expect(answer(await t.release(visit, [test]))).toEqual([409, 'RESULT_STEP_CONFLICT']);
  });

  it('says no while the lab only asks: the mode stays as it was', async () => {
    const t = await start();
    await t.save('single', { twoPeople: true });
    await t.choose(t.doctor);
    await t.withdraw();
    expect(await t.policy()).toMatchObject({ mode: 'single', twoPeople: true, fellBack: false });
    expect(t.mail().at(-1)).toMatchObject({ change: 'declined', fellBack: false });
  });

  it.each(['suspend', 'remove', 'roles', 'leave'] as const)(
    'ends by itself: %s (REQ-ACC-10)',
    async (how) => {
      const t = await start();
      // Someone else can approve, so nobody is asked about that.
      await join(t.lab, 'lab_manager');
      await t.turnOn();
      const { visit } = await t.one();
      const id = await t.memberOf(t.doctor);
      const r = await {
        suspend: () => t.ask(`members/${id}/suspend`, t.admin, 'POST', {}),
        remove: () => t.ask(`members/${id}/remove`, t.admin, 'POST', {}),
        roles: () => t.ask(`members/${id}/roles`, t.admin, 'PUT', { roles: ['auditor'] }),
        leave: () => t.ask('me/leave', t.doctor, 'POST', {}),
      }[how]();
      expect(r.statusCode, r.body).toBeLessThan(300);
      expect(await t.policy()).toMatchObject({ mode: 'single', fellBack: true, doctor: { status: 'ended', reason: 'lost' } }); // prettier-ignore
      expect(await t.stages(visit)).toEqual(['approve']);
      expect(t.mail().at(-1)).toMatchObject({ kind: 'designated_doctor_changed', change: 'lost', fellBack: true }); // prettier-ignore
    },
  );

  it('asks first when nobody would be left to approve (REQ-ACC-10)', async () => {
    const t = await start();
    await t.turnOn();
    const id = await t.memberOf(t.doctor);
    expect(answer(await t.ask(`members/${id}/suspend`, t.admin, 'POST', {}))).toEqual([409, 'LAST_APPROVER']); // prettier-ignore
    expect((await t.policy()).mode).toBe('none');
  });

  it('the lab can’t swap the Doctor while it releases under them', async () => {
    const t = await start();
    await t.turnOn();
    const other = await join(t.lab, 'pathologist');
    expect(answer(await t.choose(other))).toEqual([409, 'DOCTOR_IN_USE']);
    // The same one: nothing to do.
    expect(answer(await t.choose(t.doctor))).toEqual([200, null]);
    const { visit, test } = await t.one();
    await t.save('single');
    // Entered in the mode, and the yes still stands.
    expect((await t.bench(visit)).doctor).toBe('Test User 1');
    expect(answer(await t.release(visit, [test]))).toEqual(DONE);
    const waiting = await t.one();
    expect(await t.stages(waiting.visit)).toEqual(['approve']);
    expect((await t.bench(waiting.visit)).doctor).toBeNull();
    expect(answer(await t.choose(other))).toEqual([200, null]);
    expect((await t.policy()).doctor).toMatchObject({ status: 'asked' });
  });

  it('tells the Doctor when the lab starts to use their name', async () => {
    const t = await start();
    await t.turnOn();
    await t.save('none', { amendmentDays: 10 });
    const used = t.mail().filter((m) => m.kind === 'designated_doctor_in_use');
    expect(used).toHaveLength(1);
  });

  it('tells Lab Admins, and the Doctor it releases under, when the settings change (SEC-C-80)', async () => {
    const t = await start();
    const told = () => t.mail().filter((m) => m.kind === 'approval_settings_changed');
    await t.turnOn();
    // The Doctor has their own email for the start of it, so only the Lab Admin gets this.
    const start_ = told();
    expect(start_).toHaveLength(1);
    expect(start_[0]).toMatchObject({ mode: ['single', 'none'], labName: 'Test Lab A' });
    expect(start_[0]).not.toHaveProperty('amendmentDays');
    const { amendmentDays } = await t.policy();
    await t.save('none', { amendmentDays: 10 });
    const both = told().slice(1);
    expect(new Set(both.map((m) => m.to)).size).toBe(2);
    expect(both).toMatchObject([1, 2].map(() => ({ amendmentDays: [amendmentDays, 10] })));
    // The same again changes nothing, so nobody hears.
    await t.save('none', { amendmentDays: 10 });
    expect(told()).toHaveLength(3);
    await t.save('single', { amendmentDays: 10 });
    expect(told().slice(3).map((m) => ('mode' in m ? m.mode : null))).toEqual([['none', 'single'], ['none', 'single']]); // prettier-ignore
  });

  it('withdrawing and releasing at once: one waits for the other', async () => {
    const t = await start();
    await t.turnOn();
    const all = await Promise.all([1, 2, 3, 4].map(() => t.one()));
    const [, ...released] = await Promise.all([
      t.withdraw(),
      ...all.map((v) => t.release(v.visit, [v.test])),
    ]);
    for (const [i, r] of released.entries()) {
      const stage = await t.stages(all[i]?.visit ?? '');
      if (r.statusCode === 204) expect(stage).toEqual(['released']);
      else {
        expect(answer(r)).toEqual([409, 'RESULT_STEP_CONFLICT']);
        expect(stage).toEqual(['approve']);
      }
    }
    expect((await t.policy()).mode).toBe('single');
  });
});

describe('amending in this mode (REQ-LAB-10, P1-10e)', () => {
  const amend = (t: Awaited<ReturnType<typeof start>>, test: string, as: string) =>
    t.ask(`order-tests/${test}/amendments`, as, 'POST', {
      version: 1,
      value: '6',
      note: null,
      reason: 'Synthetic reason',
      confirmed: false,
    });

  it('waits to be released again, under the same Doctor', async () => {
    const t = await start();
    await t.turnOn();
    const { visit, test } = await t.one();
    expect(answer(await t.release(visit, [test]))).toEqual(DONE);
    expect(answer(await amend(t, test, t.technician))).toEqual([403, 'FORBIDDEN']);
    expect((await amend(t, test, t.doctor)).json()).toMatchObject({ version: 2, stage: 'release' });
    // On the bench as work to do, though its day is long finished.
    expect((await t.worklist()).data[0]?.orders[0]?.tests[0]).toMatchObject({
      status: 'to_release',
      amending: true,
    });
    expect(answer(await t.release(visit, [test], t.technician, 2))).toEqual(DONE);
    expect((await t.versions(test))[0]).toMatchObject({
      reason: 'Synthetic reason',
      steps: [{ step: 'release', doctor: 'Test User 1' }],
    });
    expect((await t.worklist()).data).toEqual([]);
  });

  it('waits for an approval once the Doctor withdrew', async () => {
    const t = await start();
    await t.turnOn();
    const { visit, test } = await t.one();
    await t.release(visit, [test]);
    await amend(t, test, t.doctor);
    await t.withdraw();
    expect(await t.stages(visit)).toEqual(['approve']);
    expect((await t.bench(visit)).tests[0]?.amends).toMatchObject({ version: 1, value: '5' });
  });
});
