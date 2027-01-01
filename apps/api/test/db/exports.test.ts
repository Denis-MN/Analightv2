// Files with many rows that leave the app (P1-15f). REQ-FIN-01, REQ-CMP-02, security/70.
// Synthetic data only.
import { randomUUID } from 'node:crypto';
import type { exportInvoices, ResponseOf } from '@labflow/contracts';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { asOwner, call, code, daysAgo, db, join, setUp, useBench } from './bench.js';

useBench();
type File = ResponseOf<typeof exportInvoices>;

async function start() {
  const bench = await setUp();
  const { lab } = bench;
  const [admin, finance] = [await join(lab, 'lab_admin'), await join(lab, 'finance_officer')];
  const invoices = (body: object = {}, as = finance, mfaAge = 0) =>
    call(as, 'POST', `/labs/${lab}/invoices/export`, body, undefined, mfaAge);
  const activity = (body: object = {}, as = admin, mfaAge = 0) =>
    call(as, 'POST', `/labs/${lab}/activity/export`, { from: daysAgo(1), to: daysAgo(0), ...body }, undefined, mfaAge); // prettier-ignore
  const exported = (action: string) =>
    asOwner(
      lab,
      sql`SELECT actor_user_id, changes FROM audit.audit_events WHERE action = ${action} ORDER BY seq`,
    );
  return { ...bench, admin, finance, invoices, activity, exported };
}
const linesOf = (r: { json: () => unknown }): string[] =>
  (r.json() as File).csv.replace('\uFEFF', '').trimEnd().split('\r\n');

describe('exporting the invoice list', () => {
  it('has the rows of the list, the patient ID and no name', async () => {
    const t = await start();
    await t.order();
    await t.order();
    const r = await t.invoices();
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.headers['content-disposition']).toBe('attachment; filename="invoices.csv"');
    const [heading, ...lines] = linesOf(r);
    expect(heading).toBe('"Invoice","Date","Due date","Patient ID","Paid by","Total","Paid","Balance","Status"'); // prettier-ignore
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^"INV-[^"]+","\d{4}-\d\d-\d\d","(\d{4}-\d\d-\d\d)?","TST-0001","Patient","100\.00","0\.00","100\.00","\w+"$/); // prettier-ignore
    expect(r.body).not.toMatch(/Test Patient|Synthetic test|\+2547/);
    expect(linesOf(await t.invoices({ status: 'paid' }))).toHaveLength(1);
    expect(linesOf(await t.invoices({ issued: { kind: 'between', from: '2020-01-01', to: '2020-01-02' } }))).toHaveLength(1); // prettier-ignore
  });

  it('is recorded with the filters and the count, never the words', async () => {
    const t = await start();
    await t.order();
    expect(linesOf(await t.invoices({ term: 'Test Patient', payment: 'cash' }))).toHaveLength(2);
    const [event] = await t.exported('export.invoices');
    expect(event).toMatchObject({
      actor_user_id: t.finance,
      changes: { payment: 'cash', searched: true, rows: 1 },
    });
    expect(JSON.stringify(event)).not.toContain('Test Patient');
  });

  it('needs the permission and a fresh code', async () => {
    const t = await start();
    const old = await t.invoices({}, t.finance, 16 * 60);
    expect([old.statusCode, code(old)]).toEqual([401, 'MFA_REQUIRED']);
    // Each of them may open the list. Only who sees the Finance page takes it out.
    for (const who of [t.technician, t.desk, await join(t.lab, 'pathologist'), await join(t.lab, 'lab_manager')]) {
      expect((await t.invoices({}, who)).statusCode).toBe(403);
    } // prettier-ignore
    expect((await t.invoices({}, (await start()).finance)).statusCode).toBe(404);
    expect((await t.invoices({ page: 1 })).statusCode).toBe(400);
    expect(await t.exported('export.invoices')).toEqual([]);
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'suspended' WHERE id = ${t.lab}`);
    expect((await t.invoices()).statusCode).toBeGreaterThanOrEqual(403);
    expect(await t.exported('export.invoices')).toEqual([]);
  });
});

describe('exporting the activity log', () => {
  it('says what the page says, in the time of the lab, and nothing that was written', async () => {
    const t = await start();
    const visit = await t.order();
    const r = await t.activity({ area: 'visits' });
    expect(r.statusCode, r.body).toBe(200);
    const [heading, ...lines] = linesOf(r);
    expect(heading).toBe('"When","Who","What","Times","Area","About","ID"');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^"${daysAgo(0)} \\d\\d:\\d\\d:\\d\\d","[^"]+","Opened a visit","1","Visits","Visit","${visit}"$`)); // prettier-ignore
    const all = await t.activity({ views: true });
    expect(all.body).not.toMatch(/Test Patient|TST-0001|\+2547|100\.00/);
    // Both are in the log from then on.
    expect(linesOf(await t.activity({ area: 'settings' })).join()).toContain('Exported the activity log'); // prettier-ignore
    expect((await t.exported('export.activity'))[0]).toMatchObject({ changes: { area: 'visits', rows: 1 } }); // prettier-ignore
  });

  it('needs the permission and a fresh code', async () => {
    const t = await start();
    expect(code(await t.activity({}, t.admin, 16 * 60))).toBe('MFA_REQUIRED');
    expect((await t.activity({}, t.finance)).statusCode).toBe(403);
    expect((await t.activity({}, await join(t.lab, 'auditor'))).statusCode).toBe(200);
    expect((await t.activity({ from: '2020-01-01' })).statusCode).toBe(400);
  });
});

it('allows 10 files an hour for each person, of every kind together', async () => {
  const t = await start();
  for (let n = 0; n < 5; n += 1) {
    expect((await t.invoices({}, t.admin)).statusCode).toBe(200);
    expect((await t.activity()).statusCode).toBe(200);
  }
  for (const r of [await t.activity(), await t.invoices({}, t.admin)]) {
    expect([r.statusCode, code(r)]).toEqual([429, 'EXPORT_LIMIT']);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(3000);
  }
  expect((await t.invoices()).statusCode).toBe(200);
});

it('refuses more than 5,000 rows, and records nothing', async () => {
  const t = await start();
  // Each in a request of its own, or they would be one line.
  const look = () =>
    db.withTenant({ tenantId: t.lab, userId: t.desk, requestId: randomUUID() }, (tx) =>
      tx.execute(
        sql`INSERT INTO audit.audit_events (tenant_id, actor_type, actor_user_id, action, entity_type, entity_id)
            VALUES (${t.lab}, 'user', ${t.desk}, 'read.get_visit', 'visit', gen_random_uuid())`,
      ),
    );
  for (let n = 0; n < 5001; n += 50) await Promise.all(Array.from({ length: 50 }, look));
  const r = await t.activity({ views: true });
  expect([r.statusCode, code(r)]).toEqual([422, 'EXPORT_TOO_LARGE']);
  expect(await t.exported('export.activity')).toEqual([]);
  expect((await t.activity()).statusCode).toBe(200);
}, 60_000);
