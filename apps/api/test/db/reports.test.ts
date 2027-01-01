// Issued reports and the public check, against Postgres (P1-11b, migration 0036).
// REQ-REP-01, REQ-REP-04, REQ-REP-06, REQ-REP-07, REQ-LAB-09, REQ-LAB-10, D-02, D-40,
// D-119, security/48, security/49. Synthetic people only (D-45, D-73).
import { randomInt, randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  PATIENTS_SHOWN_PER_HOUR,
  type checkReport,
  type getVisitReport,
  type ResponseOf,
  type searchReports,
} from '@labflow/contracts';
import { checkHash, patients } from '@labflow/db';
import {
  asOwner,
  call,
  code,
  db,
  identity,
  join,
  newLab,
  setUp,
  sign,
  useBench,
  type Row,
} from './bench.js';

useBench();

type Report = NonNullable<ResponseOf<typeof getVisitReport>['report']>;
type Checked = ResponseOf<typeof checkReport>;
const DONE = [204, null];
const answer = (r: LightMyRequestResponse) => [r.statusCode, r.statusCode < 300 ? null : code(r)];
const as = (lab: string, userId: string, query: SQL) =>
  db.withTenant({ tenantId: lab, userId, requestId: 'test' }, (tx) => tx.execute(query));
const broken = (constraint: string) => ({ cause: { constraint } });

async function start({ mode = 'single' } = {}) {
  const bench = await setUp();
  const { lab } = bench;
  const [admin, manager, doctor] = [
    await join(lab, 'lab_admin'),
    await join(lab, 'lab_manager'),
    await join(lab, 'pathologist'),
  ];
  for (const who of [manager, doctor]) await sign(lab, who);
  const saved = await call(admin, 'PUT', `/labs/${lab}/settings/approval-policy`, {
    version: 0,
    mode,
    twoPeople: false,
    amendmentDays: 30,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const approve = async (visit: string, tests: [string, number][], step = 'approve', by = doctor) =>
    answer(
      await call(by, 'POST', `/labs/${lab}/visits/${visit}/approvals`, {
        step,
        tests: tests.map(([id, version]) => ({ id, version })),
      }),
    );
  const report = async (visit: string, by = doctor): Promise<Report | null> => {
    const r = await bench.get(`visits/${visit}/report`, by);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<{ report: Report | null }>().report;
  };
  const snapshots = (visit: string) =>
    asOwner(
      lab,
      sql`SELECT v.* FROM app.report_versions v
            JOIN app.reports r ON r.tenant_id = v.tenant_id AND r.id = v.report_id
           WHERE r.visit_id = ${visit} ORDER BY v.version_no`,
    );
  /** What the newest version prints. */
  const printed = async (visit: string) =>
    (await snapshots(visit)).at(-1)?.['snapshot'] as Record<string, Row> & { tests: Row[] };
  const amend = async (test: string, value: string, version = 1) =>
    call(doctor, 'POST', `/labs/${lab}/order-tests/${test}/amendments`, {
      version,
      value,
      note: null,
      reason: 'Synthetic reason',
      confirmed: false,
    });
  /** A visit with one released result, 5. */
  const released = async () => {
    const visit = await bench.order();
    const [test = ''] = await bench.testsOf(visit);
    await bench.enter(test, '5');
    expect(await approve(visit, [[test, 1]])).toEqual(DONE);
    return { visit, test };
  };
  return { ...bench, admin, manager, doctor, approve, report, snapshots, printed, amend, released };
}

/** Counts live in the database, so every run has addresses of its own. */
const address = () => `10.${[0, 0, 0].map(() => String(randomInt(1, 250))).join('.')}`;
const check = (value: string, ip = address()) =>
  call('', 'POST', '/report-checks', { code: value }, undefined, 0, ip);
const checked = async (versionId: string): Promise<Checked> => {
  const r = await check(identity.checkCodes.codeOf(versionId));
  expect(r.statusCode, r.body).toBe(200);
  return r.json<Checked>();
};

describe('issuing (REQ-REP-01, D-119)', () => {
  it('approving the last result issues the report, in the same step', async () => {
    const t = await start();
    const visit = await t.order();
    expect(await t.report(visit)).toBeNull();
    const [test = ''] = await t.testsOf(visit);
    await t.enter(test, '5', { note: 'Synthetic note' });
    expect(await t.report(visit)).toBeNull();
    expect(await t.approve(visit, [[test, 1]])).toEqual(DONE);
    const report = await t.report(visit);
    expect(report?.number).toMatch(/^RPT-\d{4}-0001$/);
    expect(report?.versions).toEqual([
      {
        id: expect.any(String) as string,
        version: 1,
        issuedAt: expect.any(String) as string,
        interim: false,
        amended: false,
        ready: false,
        approvedBy: ['Test User 1'],
        changes: [],
      },
    ]);
    expect(await t.printed(visit)).toMatchObject({
      lab: { name: 'Test Lab A' },
      patient: { name: 'Test Patient TST-0001', number: 'TST-0001', ageMonths: 432 },
      requestedBy: null,
      collected: '2 Jan 2026, 08:15',
      replaces: null,
      waiting: [],
      tests: [
        {
          name: 'Synthetic TST-1',
          category: 'Synthetic',
          specimen: 'Serum',
          value: '5',
          unit: 'g/L',
          flag: 'normal',
          note: 'Synthetic note',
          reason: null,
          before: null,
          enteredBy: { id: t.technician, name: 'Test User 1' },
          approvedBy: {
            step: 'approved',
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

  it('is interim while tests wait, and names them without a value', async () => {
    const t = await start();
    const second = await t.addTest('TST-2', { kind: 'text' });
    const visit = await t.order([t.itemId, second]);
    const [one = '', two = ''] = await t.testsOf(visit);
    await t.enter(one, '5');
    await t.enter(two, 'Synthetic words nobody approved');
    expect(await t.approve(visit, [[one, 1]])).toEqual(DONE);
    expect((await t.report(visit))?.versions).toMatchObject([{ version: 1, interim: true }]);
    const first = await t.printed(visit);
    expect(first).toMatchObject({ waiting: ['Synthetic TST-2'], tests: [{ value: '5' }] });
    expect(JSON.stringify(first)).not.toContain('nobody approved');

    expect(await t.approve(visit, [[two, 1]])).toEqual(DONE);
    // The final one replaces it. Nothing was amended.
    expect((await t.report(visit))?.versions).toMatchObject([
      { version: 2, interim: false, amended: false, changes: [] },
      { version: 1, interim: true },
    ]);
    expect(await t.printed(visit)).toMatchObject({ waiting: [], replaces: { version: 1 } });
  });

  it('checking alone issues nothing, and the report names who checked', async () => {
    const t = await start({ mode: 'two_step' });
    const visit = await t.order();
    const [test = ''] = await t.testsOf(visit);
    await t.enter(test, '5');
    expect(await t.approve(visit, [[test, 1]], 'check', t.manager)).toEqual(DONE);
    expect(await t.report(visit)).toBeNull();
    expect(await t.approve(visit, [[test, 1]])).toEqual(DONE);
    expect(await t.printed(visit)).toMatchObject({
      lab: { labManager: 'Lab Manager' },
      tests: [{ approvedBy: { checkedBy: 'Test User 1' } }],
    });
  });

  it('cancelling the only order that waited finishes an interim report', async () => {
    const t = await start();
    const second = await t.addTest('TST-2');
    const visit = await t.order([t.itemId, second]);
    const [one = ''] = await t.testsOf(visit);
    await t.enter(one, '5');
    expect(await t.approve(visit, [[one, 1]])).toEqual(DONE);
    const [order] = await asOwner(
      t.lab,
      sql`SELECT o.id FROM app.orders o JOIN app.order_tests x ON x.order_id = o.id
           WHERE o.visit_id = ${visit} AND x.id <> ${one}`,
    );
    const cancel = await call(
      t.admin,
      'POST',
      `/labs/${t.lab}/orders/${String(order?.['id'])}/cancel`,
      { reason: 'Synthetic reason' },
    );
    expect(cancel.statusCode, cancel.body).toBe(204);
    expect((await t.report(visit))?.versions).toMatchObject([
      { version: 2, interim: false },
      { version: 1, interim: true },
    ]);
  });

  it('completes the booking once nothing is left to come', async () => {
    const t = await start();
    const second = await t.addTest('TST-2');
    const booking = randomUUID();
    await asOwner(
      t.lab,
      sql`INSERT INTO app.bookings (id, tenant_id, patient_id, scheduled_at, notes, booked_by)
          VALUES (${booking}, ${t.lab}, ${t.patientId}, now(), 'Synthetic note', ${t.desk})`,
    );
    await asOwner(
      t.lab,
      sql`UPDATE app.bookings SET status = 'arrived', arrived_at = now(), arrived_by = ${t.desk}`,
    );
    const visit = await t.order([t.itemId, second], { bookingId: booking });
    const [one = '', two = ''] = await t.testsOf(visit);
    const status = async () =>
      (await asOwner(t.lab, sql`SELECT status FROM app.bookings WHERE id = ${booking}`))[0]?.['status']; // prettier-ignore
    await t.enter(one, '5');
    await t.enter(two, '6');
    await t.approve(visit, [[one, 1]]);
    expect(await status()).toBe('arrived');
    await t.approve(visit, [[two, 1]]);
    expect(await status()).toBe('completed');
  });

  it('two approvals at once make two versions of one report', async () => {
    const t = await start();
    const second = await t.addTest('TST-2');
    const visit = await t.order([t.itemId, second]);
    const [one = '', two = ''] = await t.testsOf(visit);
    await t.enter(one, '5');
    await t.enter(two, '6');
    const answers = await Promise.all([t.approve(visit, [[one, 1]]), t.approve(visit, [[two, 1]])]);
    expect(answers).toEqual([DONE, DONE]);
    expect((await t.report(visit))?.versions).toMatchObject([
      { version: 2, interim: false },
      { version: 1, interim: true },
    ]);
  });

  it('a lab that is not verified yet issues none (D-02, REQ-REP-07)', async () => {
    const t = await start();
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'pending_review'`);
    const { visit } = await t.released();
    expect(await t.report(visit)).toBeNull();
    // Nor can anything else put one in.
    const report = randomUUID();
    await as(
      t.lab,
      t.doctor,
      sql`INSERT INTO app.reports (id, tenant_id, visit_id, report_number)
          VALUES (${report}, ${t.lab}, ${visit}, 'RPT-2026-9999')`,
    );
    await expect(as(t.lab, t.doctor, version(t.lab, report))).rejects.toMatchObject(
      broken('report_versions_lab_active'),
    );
  });
});

const version = (lab: string, report: string, snapshot = '{}') =>
  sql`INSERT INTO app.report_versions (tenant_id, report_id, version_no, interim, amended,
                                       snapshot, check_hash, issued_by)
      VALUES (${lab}, ${report}, 7, false, false, ${snapshot}::jsonb,
              ${checkHash(randomUUID())}, ${randomUUID()})`;

describe('an amendment (REQ-LAB-10, security/48)', () => {
  it('prints the old value until the new one is approved, then says what changed', async () => {
    const t = await start();
    const second = await t.addTest('TST-2');
    const visit = await t.order([t.itemId, second]);
    const [one = '', two = ''] = await t.testsOf(visit);
    await t.enter(one, '5');
    await t.enter(two, '6');
    await t.approve(visit, [[one, 1]]);
    expect((await t.amend(one, '7')).statusCode).toBe(200);
    // The other test goes out while the amendment waits.
    await t.approve(visit, [[two, 1]]);
    expect(await t.printed(visit)).toMatchObject({
      tests: [
        { value: '5', reason: null },
        { value: '6', reason: null },
      ],
    });
    expect(await t.approve(visit, [[one, 2]])).toEqual(DONE);
    expect(await t.printed(visit)).toMatchObject({
      replaces: { version: 2 },
      tests: [{ value: '7', reason: 'Synthetic reason', before: '5' }, { value: '6' }],
    });
    expect((await t.report(visit))?.versions).toMatchObject([
      {
        version: 3,
        amended: true,
        changes: [{ test: 'Synthetic TST-1', reason: 'Synthetic reason' }],
      },
      { version: 2, amended: false },
      { version: 1, amended: false },
    ]);
  });

  it('that was withdrawn is never printed', async () => {
    const t = await start();
    const second = await t.addTest('TST-2');
    const visit = await t.order([t.itemId, second]);
    const [one = '', two = ''] = await t.testsOf(visit);
    await t.enter(one, '5');
    await t.enter(two, '6');
    await t.approve(visit, [[one, 1]]);
    await t.amend(one, '7');
    const back = await call(
      t.doctor,
      'POST',
      `/labs/${t.lab}/order-tests/${one}/amendments/withdraw`,
      { version: 2 },
    );
    expect(back.statusCode, back.body).toBeLessThan(300);
    await t.approve(visit, [[two, 1]]);
    expect(await t.printed(visit)).toMatchObject({ tests: [{ value: '5' }, { value: '6' }] });
  });
});

describe('what a version says', () => {
  it('stays as it was when people, the patient and the lab change', async () => {
    const t = await start();
    const { visit } = await t.released();
    const [before] = await t.snapshots(visit);
    await asOwner(t.lab, sql`UPDATE app.tenants SET name = 'Test Lab B'`);
    await asOwner(
      t.lab,
      sql`UPDATE app.memberships SET display_name = 'Test User 9', title = 'Other'`,
    );
    expect((await t.snapshots(visit))[0]).toEqual(before);
  });

  it('is written by the database, whatever it is told', async () => {
    const t = await start();
    const { visit } = await t.released();
    const [first] = await t.snapshots(visit);
    const report = String(first?.['report_id']);
    await as(t.lab, t.doctor, version(t.lab, report, '{"tests":[{"value":"99"}]}'));
    const all = await t.snapshots(visit);
    expect(all[1]).toMatchObject({ version_no: 2, issued_by: t.doctor, snapshot: { tests: [{ value: '5' }] } }); // prettier-ignore
  });

  it('never changes, and only the worker adds the file', async () => {
    const t = await start();
    const { visit } = await t.released();
    await expect(
      as(t.lab, t.doctor, sql`UPDATE app.report_versions SET snapshot = '{}'`),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    await expect(as(t.lab, t.doctor, sql`DELETE FROM app.report_versions`)).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    const file = randomUUID();
    await asOwner(
      t.lab,
      sql`INSERT INTO app.files (id, tenant_id, kind, storage_key, mime_type, size_bytes, sha256,
                storage_version)
          VALUES (${file}, ${t.lab}, 'report_pdf',
                  ${`tenants/${t.lab}/report_pdf/2026/12/${file}.pdf`}, 'application/pdf', 1,
                  ${'0'.repeat(64)}, 'v-1')`,
    );
    await expect(
      as(t.lab, t.doctor, sql`UPDATE app.report_versions SET file_id = ${file}`),
    ).rejects.toMatchObject(broken('report_versions_fixed'));
    expect((await t.report(visit))?.versions).toMatchObject([{ ready: false }]);
  });

  it('needs something to report', async () => {
    const t = await start();
    const visit = await t.order();
    const report = randomUUID();
    await as(
      t.lab,
      t.doctor,
      sql`INSERT INTO app.reports (id, tenant_id, visit_id, report_number)
          VALUES (${report}, ${t.lab}, ${visit}, 'RPT-2026-9999')`,
    );
    await expect(as(t.lab, t.doctor, version(t.lab, report))).rejects.toMatchObject(
      broken('report_versions_empty'),
    );
  });
});

describe('downloading (REQ-REP-04)', () => {
  it('says it is being made, and asks the worker once', async () => {
    const t = await start();
    const { visit } = await t.released();
    const id = (await t.report(visit))?.versions[0]?.id ?? '';
    for (let i = 0; i < 2; i++) {
      const r = await t.get(`report-versions/${id}/download`, t.doctor);
      expect(r.json()).toEqual({ state: 'preparing' });
    }
    const asked = () =>
      asOwner(t.lab, sql`SELECT id, sealed FROM app.outbox WHERE topic = 'report.render'`);
    expect(await asked()).toMatchObject([{ sealed: null }]);
    // The worker gave up. The next person who wants it starts it again.
    await asOwner(t.lab, sql`UPDATE app.outbox SET processed_at = now(), outcome = 'gave_up'`);
    await t.get(`report-versions/${id}/download`, t.doctor);
    expect(await asked()).toHaveLength(2);
  });

  it('gives a 60 second link once the file is there, and records it', async () => {
    const t = await start();
    const { visit } = await t.released();
    const id = (await t.report(visit))?.versions[0]?.id ?? '';
    const file = randomUUID();
    await asOwner(
      t.lab,
      sql`INSERT INTO app.files (id, tenant_id, kind, storage_key, mime_type, size_bytes, sha256,
                storage_version)
          VALUES (${file}, ${t.lab}, 'report_pdf',
                  ${`tenants/${t.lab}/report_pdf/2026/12/${file}.pdf`}, 'application/pdf', 1,
                  ${'0'.repeat(64)}, 'v-1')`,
    );
    await asOwner(t.lab, sql`ALTER TABLE app.report_versions DISABLE TRIGGER report_version_rules`);
    try {
      await asOwner(t.lab, sql`UPDATE app.report_versions SET file_id = ${file} WHERE id = ${id}`);
    } finally {
      await asOwner(
        t.lab,
        sql`ALTER TABLE app.report_versions ENABLE TRIGGER report_version_rules`,
      );
    }
    const r = await t.get(`report-versions/${id}/download`, t.doctor);
    expect(r.json()).toMatchObject({
      state: 'ready',
      url: expect.stringContaining(file) as string,
    });
    const events = await asOwner(
      t.lab,
      sql`SELECT actor_user_id FROM audit.audit_events
           WHERE action = 'read.file_link' AND entity_id = ${file}`,
    );
    expect(events).toEqual([{ actor_user_id: t.doctor }]);
    expect((await t.report(visit))?.versions).toMatchObject([{ ready: true }]);
  });

  it('is for people who may, in their own lab', async () => {
    const t = await start();
    const { visit } = await t.released();
    const id = (await t.report(visit))?.versions[0]?.id ?? '';
    const finance = await join(t.lab, 'finance_officer');
    const other = await newLab();
    const stranger = await join(other, 'lab_admin');
    for (const what of ['download', 'check-link']) {
      expect((await t.get(`report-versions/${id}/${what}`, finance)).statusCode).toBe(403);
      const away = await call(stranger, 'GET', `/labs/${other}/report-versions/${id}/${what}`);
      expect(away.statusCode).toBe(404);
      const none = await t.get(`report-versions/${randomUUID()}/${what}`, t.doctor);
      expect(none.statusCode).toBe(404);
    }
    expect((await call(stranger, 'GET', `/labs/${other}/visits/${visit}/report`)).statusCode).toBe(404); // prettier-ignore
  });
});

describe('the archive (REQ-REP-01, security/52)', () => {
  type Found = ResponseOf<typeof searchReports>;
  const archive =
    (t: Awaited<ReturnType<typeof start>>, by = t.doctor) =>
    async (body: object) => {
      const r = await call(by, 'POST', `/labs/${t.lab}/reports/search`, body);
      expect(r.statusCode, r.body).toBe(200);
      return r.json<Found>();
    };
  const looks = (lab: string) =>
    asOwner(lab, sql`SELECT changes FROM audit.audit_events WHERE action = 'read.search_reports'`);

  it('shows how far every visit is, newest first, and finds by status', async () => {
    const t = await start();
    const second = await t.addTest('TST-2');
    const search = archive(t);
    const pending = await t.order();
    const waiting = await t.order();
    await t.enter((await t.testsOf(waiting))[0] ?? '', '5');
    const back = await t.order();
    const [wrong = ''] = await t.testsOf(back);
    await t.enter(wrong, '5');
    const sent = await call(t.doctor, 'POST', `/labs/${t.lab}/visits/${back}/returns`, {
      tests: [{ id: wrong, version: 1 }],
      comment: 'Synthetic comment',
    });
    expect(sent.statusCode, sent.body).toBe(204);
    const interim = await t.order([t.itemId, second]);
    const [one = ''] = await t.testsOf(interim);
    await t.enter(one, '5');
    await t.approve(interim, [[one, 1]]);
    const { visit: amended, test } = await t.released();
    await t.amend(test, '7');
    await t.approve(amended, [[test, 2]]);

    const all = await search({});
    expect(all.total).toBe(5);
    expect(all.data.map((r) => [r.visitId, r.status])).toEqual([
      [amended, 'amended'],
      [interim, 'released'],
      [back, 'sent_back'],
      [waiting, 'waiting'],
      [pending, 'not_released'],
    ]);
    expect(all.data[0]).toMatchObject({
      patient: { id: t.patientId },
      tests: ['Synthetic TST-1'],
      report: { versions: [{ version: 2, amended: true }, { version: 1 }] },
    });
    expect(all.data[1]).toMatchObject({
      tests: ['Synthetic TST-1', 'Synthetic TST-2'],
      report: { versions: [{ interim: true }] },
    });
    expect(all.data[2]?.report).toBeNull();
    for (const { visitId, status } of all.data) {
      const only = await search({ status });
      expect([only.total, only.data.map((r) => r.visitId)]).toEqual([1, [visitId]]);
    }
    // A cancelled order leaves nothing to report.
    const orders = await asOwner(t.lab, sql`SELECT id FROM app.orders WHERE visit_id = ${pending}`);
    const cancel = await call(
      t.doctor,
      'POST',
      `/labs/${t.lab}/orders/${String(orders[0]?.['id'])}/cancel`,
      { reason: 'Synthetic reason' },
    );
    expect(cancel.statusCode, cancel.body).toBe(204);
    expect((await search({})).total).toBe(4);
  });

  it('finds by name, patient ID, report number, day and payment', async () => {
    const t = await start();
    const { visit } = await t.released();
    await t.order();
    const search = archive(t);
    const number = (await t.report(visit))?.number ?? '';
    const [p] = await asOwner(
      t.lab,
      sql`SELECT patient_number, full_name, to_char(now() AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD') AS today
            FROM app.patients WHERE id = ${t.patientId}`,
    );
    const found = async (body: object) => (await search(body)).total;
    expect(await found({ term: number.toLowerCase() })).toBe(1);
    expect(await found({ term: String(p?.['patient_number']) })).toBe(2);
    expect(await found({ term: String(p?.['full_name']).toLowerCase() })).toBe(2);
    expect(await found({ term: 'nobody at all' })).toBe(0);
    // Letters that mean something to a database are only letters.
    expect(await found({ term: '%' })).toBe(0);
    expect(await found({ payment: 'cash' })).toBe(2);
    expect(await found({ payment: 'credit' })).toBe(0);
    const today = String(p?.['today']);
    expect(await found({ released: { kind: 'last', days: 1 } })).toBe(1);
    expect(await found({ released: { kind: 'between', from: today, to: today } })).toBe(1);
    expect(await found({ released: { kind: 'between', from: '2020-01-01', to: '2020-01-31' } })).toBe(0); // prettier-ignore
    expect((await search({ page: 2 })).data).toEqual([]);
  });

  it('is only for people who may see reports, in their own lab, and is recorded without the words', async () => {
    const t = await start();
    await t.released();
    for (const role of ['receptionist', 'finance_officer'] as const) {
      const r = await call(await join(t.lab, role), 'POST', `/labs/${t.lab}/reports/search`, {});
      expect(answer(r)).toEqual([403, 'FORBIDDEN']);
    }
    const wrong = await call(t.doctor, 'POST', `/labs/${t.lab}/reports/search`, { q: 'x' });
    expect(wrong.statusCode).toBe(400);
    const other = await newLab();
    const stranger = await join(other, 'lab_admin');
    const away = await call(stranger, 'POST', `/labs/${t.lab}/reports/search`, {});
    expect(away.statusCode).toBe(404);
    const theirs = await call(stranger, 'POST', `/labs/${other}/reports/search`, {});
    expect(theirs.json()).toEqual({ data: [], total: 0, page: 1 });
    expect(await looks(t.lab)).toEqual([]);
    await archive(t)({ term: 'Zebra' });
    await archive(t)({});
    expect((await looks(t.lab)).map((e) => e['changes'])).toEqual([
      { shown: 0, total: 0 },
      { shown: 1, total: 1 },
    ]);
  });

  it('counts toward the same hourly limit as the patient search (SEC-C-71)', async () => {
    const t = await start();
    await t.released();
    await db.withTenant({ tenantId: t.lab, userId: t.doctor, requestId: 'test' }, (tx) =>
      patients.recordReportSearch(tx, t.lab, PATIENTS_SHOWN_PER_HOUR - 1, 5000),
    );
    expect((await archive(t)({})).total).toBe(1);
    const refused = await call(t.doctor, 'POST', `/labs/${t.lab}/reports/search`, {});
    expect(answer(refused)).toEqual([429, 'PATIENT_SEARCH_LIMIT']);
    const people = await call(t.doctor, 'POST', `/labs/${t.lab}/patients/search`, {});
    expect(answer(people)).toEqual([429, 'PATIENT_SEARCH_LIMIT']);
  });

  it('opens in a suspended lab, which can still read', async () => {
    const t = await start();
    await t.released();
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'suspended'`);
    expect((await archive(t, t.admin)({})).total).toBe(1);
  });
});

describe('the public check (REQ-REP-06, D-40)', () => {
  it('shows the lab and the report, and nothing about the patient', async () => {
    const t = await start();
    await asOwner(
      t.lab,
      sql`UPDATE app.tenants SET licence_number = 'TST-LIC-1', licence_verified_at = now()`,
    );
    const { visit, test } = await t.released();
    const report = await t.report(visit);
    const [first] = report?.versions ?? [];
    const link = await t.get(`report-versions/${first?.id ?? ''}/check-link`, t.doctor);
    const url = link.json<{ url: string }>().url;
    expect(url).toMatch(/\/r\/[A-Za-z0-9_-]{22}$/);
    const r = await check(url.slice(-22));
    expect(r.json()).toEqual({
      laboratory: 'Test Lab A',
      verified: true,
      licenceNumber: 'TST-LIC-1',
      reportNumber: report?.number,
      reportDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
      status: 'valid',
      interim: false,
    });
    // The code isn't in the database, and copying the link is recorded.
    const rows = await asOwner(t.lab, sql`SELECT v::text AS row FROM app.report_versions v`);
    expect(JSON.stringify(rows)).not.toContain(url.slice(-22));
    const looks = await asOwner(
      t.lab,
      sql`SELECT 1 FROM audit.audit_events WHERE entity_id = ${first?.id ?? ''} AND action LIKE 'read.%'`,
    );
    expect(looks).toHaveLength(1);

    await t.amend(test, '6');
    // Not approved yet, so nobody outside hears of it.
    expect(await checked(first?.id ?? '')).toMatchObject({ status: 'valid' });
    await t.approve(visit, [[test, 2]]);
    expect(await checked(first?.id ?? '')).toMatchObject({ status: 'amended' });
    const now = (await t.report(visit))?.versions[0]?.id ?? '';
    expect(await checked(now)).toMatchObject({ status: 'valid' });
  });

  it('says replaced, not amended, when the final report follows an interim one (D-124)', async () => {
    const t = await start();
    const second = await t.addTest('TST-2');
    const visit = await t.order([t.itemId, second]);
    const [one = '', two = ''] = await t.testsOf(visit);
    await t.enter(one, '5');
    await t.enter(two, '6');
    await t.approve(visit, [[one, 1]]);
    const interim = (await t.report(visit))?.versions[0]?.id ?? '';
    expect(await checked(interim)).toMatchObject({ status: 'valid', interim: true });
    await t.approve(visit, [[two, 1]]);
    const final = (await t.report(visit))?.versions[0]?.id ?? '';
    expect(await checked(interim)).toMatchObject({ status: 'replaced', interim: true });
    expect(await checked(final)).toMatchObject({ status: 'valid', interim: false });
    // A result did change after both of them.
    await t.amend(one, '7');
    await t.approve(visit, [[one, 2]]);
    expect(await checked(interim)).toMatchObject({ status: 'amended' });
    expect(await checked(final)).toMatchObject({ status: 'amended' });
  });

  it('says a lab is not verified once its licence needs a new look', async () => {
    const t = await start();
    const { visit } = await t.released();
    const id = (await t.report(visit))?.versions[0]?.id ?? '';
    expect(await checked(id)).toMatchObject({ verified: false });
  });

  it('gives one answer for every code that opens nothing', async () => {
    const answers = [];
    for (const value of ['', 'x', randomUUID(), 'A'.repeat(22), checkHash('x')]) {
      const r = await check(value);
      const { requestId, ...body } = r.json<Record<string, unknown>>();
      expect(requestId).toBeDefined();
      answers.push(JSON.stringify([r.statusCode, body]));
    }
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain('404');
  });

  it('stops someone who tries many', async () => {
    const statuses = [];
    const ip = address();
    for (let i = 0; i < 62; i++) statuses.push((await check('A'.repeat(22), ip)).statusCode);
    expect(statuses[0]).toBe(404);
    expect(statuses.at(-1)).toBe(429);
    expect((await check('A'.repeat(22))).statusCode).toBe(404);
  });

  it('leaves the lab of the connection as it was', async () => {
    const t = await start();
    const { visit } = await t.released();
    const id = (await t.report(visit))?.versions[0]?.id ?? '';
    const hash = checkHash(identity.checkCodes.codeOf(id));
    const other = await newLab();
    const seen = await db.withTenant(
      { tenantId: other, userId: randomUUID(), requestId: 'test' },
      async (tx) => {
        // prettier-ignore
        const found = await tx.execute(sql`SELECT lab_name FROM identity.report_check(${hash})`);
        const after = await tx.execute(sql`SELECT app.current_tenant_id() AS lab, (SELECT count(*)::int FROM app.reports) AS n`); // prettier-ignore
        return [found.rows.length, after.rows[0]];
      },
    );
    expect(seen).toEqual([1, { lab: other, n: 0 }]);
  });
});
