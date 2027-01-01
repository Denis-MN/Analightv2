// The activity log of a lab against the real database (P1-15d, migration 0045). REQ-CMP-02,
// W-29, security/68. Synthetic data only.
import { randomUUID } from 'node:crypto';
import { ACTIVITY_PER_PAGE, type ResponseOf, type searchActivity } from '@labflow/contracts';
import { QUIET_TABLES, TOLD_TABLES } from '@labflow/db';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { asOwner, call, code, daysAgo, db, join, setUp, sign, useBench } from './bench.js';

useBench();

type Found = ResponseOf<typeof searchActivity>;

async function start() {
  const bench = await setUp();
  const { lab } = bench;
  const admin = await join(lab, 'lab_admin');
  const doctor = await join(lab, 'pathologist');
  await sign(lab, doctor);
  await asOwner(lab, sql`UPDATE app.tenants SET status = 'active' WHERE id = ${lab}`);
  const url = `/labs/${lab}/activity/search`;
  const ask = (body: object = {}, as = admin) =>
    call(as, 'POST', url, { from: daysAgo(1), to: daysAgo(0), ...body });
  const log = async (body: object = {}, as = admin): Promise<Found> => {
    const r = await ask(body, as);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Found>();
  };
  const events = async (body: object = {}) => (await log(body)).data.map((l) => l.event);
  const memberOf = async (user: string) =>
    String((await asOwner(lab, sql`SELECT id FROM app.memberships WHERE user_id = ${user}`))[0]?.['id']); // prettier-ignore
  return { ...bench, admin, doctor, url, ask, log, events, memberOf };
}

describe('the activity log (W-29)', () => {
  it('has a place for every table whose changes are recorded', async () => {
    const t = await start();
    const tables = await asOwner(
      t.lab,
      sql`SELECT c.relname AS name FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
           WHERE g.tgname = 'audit_row_change' ORDER BY 1`,
    );
    // A new table fails here: tell about it in activity.ts, or say why it stays quiet.
    expect([...TOLD_TABLES, ...QUIET_TABLES].sort()).toEqual(tables.map((r) => r['name']));
  });

  it('says who did what, and never what was written', async () => {
    const t = await start();
    const visit = await t.order();
    const [test] = await t.testsOf(visit);
    await t.enter(test, '12');
    const r = await call(t.doctor, 'POST', `/labs/${t.lab}/visits/${visit}/approvals`, { step: 'approve', tests: [{ id: test, version: 1 }] }); // prettier-ignore
    expect(r.statusCode, r.body).toBe(204);
    const found = await t.log();
    const line = (event: string) => found.data.find((l) => l.event === event);
    const toVisit = { kind: 'visit', id: visit, providerId: null };
    expect(line('visit.opened')).toMatchObject({ target: toVisit, times: 1 });
    expect(line('result.entered')).toMatchObject({ target: toVisit });
    expect(line('result.approved')).toMatchObject({ target: toVisit });
    expect(line('report.issued')).toMatchObject({ target: toVisit });
    expect(line('result.approved')?.by).toBe(line('report.issued')?.by);
    expect(line('patient.registered')?.target).toEqual({ kind: 'patient', id: t.patientId, providerId: null }); // prettier-ignore
    const times = found.data.map((l) => l.at);
    expect(times).toEqual([...times].sort().reverse());
    for (const secret of ['Test Patient', 'TST-0001', '+2547', 'high', 'Test Town']) {
      expect(JSON.stringify(found)).not.toContain(secret);
    }
    for (const l of found.data) {
      expect(Object.keys(l).sort()).toEqual(['at', 'by', 'event', 'id', 'target', 'times']);
    }
    // Looks are left out until asked for.
    expect(found.data.some((l) => l.event.startsWith('view.'))).toBe(false);
  });

  it('follows money to its invoice, and keeps amounts and reasons out', async () => {
    const t = await start();
    await t.order();
    const [invoice] = await asOwner(t.lab, sql`SELECT id FROM app.invoices`);
    const id = String(invoice?.['id']);
    const paid = await call(t.desk, 'POST', `/labs/${t.lab}/invoices/${id}/payments`, { amount: '37.41', method: 'cash', reference: null, paidOn: daysAgo(0) }, `test-key-${randomUUID()}`); // prettier-ignore
    expect(paid.statusCode, paid.body).toBe(201);
    await asOwner(t.lab, sql`UPDATE app.payments SET voided_at = now(), voided_by = ${t.admin}, void_reason = 'Synthetic reason'`); // prettier-ignore
    const found = await t.log({ area: 'billing' });
    expect(found.data.map((l) => l.event)).toEqual(['payment.voided', 'payment.recorded']);
    expect(found.data.map((l) => l.target)).toEqual([0, 1].map(() => ({ kind: 'invoice', id, providerId: null }))); // prettier-ignore
    expect(JSON.stringify(found)).not.toMatch(/37\.41|Synthetic/);
    expect(await t.events({ events: ['payment.voided'] })).toEqual(['payment.voided']);
  });

  it('shows changes to staff: roles, and being suspended', async () => {
    const t = await start();
    const member = await t.memberOf(t.technician);
    await asOwner(t.lab, sql`UPDATE app.membership_roles SET revoked_at = now(), revoked_by = ${t.admin} WHERE membership_id = ${member}`); // prettier-ignore
    await asOwner(t.lab, sql`UPDATE app.memberships SET status = 'suspended', suspended_at = now() WHERE id = ${member}`); // prettier-ignore
    await asOwner(t.lab, sql`UPDATE app.memberships SET version = version + 1 WHERE id = ${member}`); // prettier-ignore
    // The last one only moved a version: no line.
    expect((await t.events({ area: 'staff' })).slice(0, 2)).toEqual(['member.suspended', 'member.roles_changed']); // prettier-ignore
  });

  it('filters by person, day and area, and adds looks when asked', async () => {
    const t = await start();
    const visit = await t.order();
    await call(t.doctor, 'GET', `/labs/${t.lab}/visits/${visit}`);
    const doctor = await t.memberOf(t.doctor);
    // Their own signature, from the start of the test.
    expect(await t.events({ membershipId: doctor })).toEqual(['member.changed']);
    expect(await t.events({ membershipId: doctor, views: true })).toEqual(['view.visit', 'member.changed']); // prettier-ignore
    expect(await t.events({ membershipId: doctor, views: true, area: 'billing' })).toEqual([]);
    expect(await t.events({ membershipId: randomUUID(), views: true })).toEqual([]);
    expect(await t.events({ from: daysAgo(9), to: daysAgo(5) })).toEqual([]);
    expect(await t.events({ area: 'visits' })).toEqual(['visit.opened']);
    // Nothing is both.
    expect(await t.events({ area: 'visits', events: ['payment.voided'] })).toEqual([]);
  });

  it('makes one line of what one request did many times', async () => {
    const t = await start();
    const items = [t.itemId];
    for (const n of [2, 3]) items.push(await t.addTest(`TST-${String(n)}`, {}));
    const visit = await t.order(items);
    const tests = await t.testsOf(visit);
    for (const test of tests) await t.enter(test, '5');
    const r = await call(t.doctor, 'POST', `/labs/${t.lab}/visits/${visit}/approvals`, { step: 'approve', tests: tests.map((id) => ({ id, version: 1 })) }); // prettier-ignore
    expect(r.statusCode, r.body).toBe(204);
    const lines = (await t.log({ area: 'results' })).data;
    expect(lines.map((l) => [l.event, l.times])).toEqual([
      ['result.approved', 3],
      ...tests.map(() => ['result.entered', 1]),
    ]);
  });

  it('gives 50 at a time, each line once', async () => {
    const t = await start();
    for (let n = 0; n < ACTIVITY_PER_PAGE + 5; n += 1) {
      // Each in a request of its own.
      await db.withTenant({ tenantId: t.lab, userId: t.admin, requestId: randomUUID() }, (tx) =>
        tx.execute(
          sql`INSERT INTO app.test_categories (tenant_id, name, sort_order)
              VALUES (${t.lab}, ${`Synthetic ${String(n)}`}, ${n + 100})`,
        ),
      );
    }
    const first = await t.log({ area: 'catalogue', events: ['category.changed'] });
    expect([first.data.length, first.next !== null]).toEqual([ACTIVITY_PER_PAGE, true]);
    const second = await t.log({ events: ['category.changed'], before: first.next });
    expect(second.next).toBeNull();
    expect(second.data.length).toBeGreaterThanOrEqual(5);
    const ids = [...first.data, ...second.data].map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is for Lab Admins and Auditors, of their own lab', async () => {
    const t = await start();
    expect((await t.ask({}, await join(t.lab, 'auditor'))).statusCode).toBe(200);
    for (const role of ['pathologist', 'lab_manager', 'finance_officer', 'receptionist', 'lab_technician'] as const) {
      const r = await t.ask({}, await join(t.lab, role));
      expect([r.statusCode, code(r)], role).toEqual([403, 'FORBIDDEN']);
    } // prettier-ignore
    const other = await start();
    expect((await other.ask({}, t.admin)).statusCode).toBe(404);
    // An id of another lab finds nothing, and its lines are never here.
    const theirs = (await t.log()).data.map((l) => l.id);
    expect(await other.events({ membershipId: await t.memberOf(t.admin) })).toEqual([]);
    expect((await other.log()).data.map((l) => l.id)).not.toContain(theirs[0]);
    expect((await other.log({ before: theirs[0] })).data).toEqual([]);
    for (const body of [{ from: daysAgo(0), to: daysAgo(1) }, { from: '2020-01-01' }, { before: 'x' }, { events: [] }]) {
      expect((await t.ask(body)).statusCode).toBe(400);
    } // prettier-ignore
  });

  it('records each search with its filters, and no name', async () => {
    const t = await start();
    const membershipId = await t.memberOf(t.doctor);
    await t.log({ membershipId, area: 'staff' });
    const [look] = await asOwner(t.lab, sql`SELECT changes FROM audit.audit_events WHERE action = 'read.search_activity'`); // prettier-ignore
    expect(look?.['changes']).toMatchObject({ membershipId, area: 'staff', views: false, listed: 1 }); // prettier-ignore
    expect(await t.events({ views: true, area: 'settings' })).toContain('view.page');
  });
});
