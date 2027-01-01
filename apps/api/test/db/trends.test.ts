// One test over time, against Postgres (P1-14a). REQ-LAB-13, REQ-ACC-23, SEC-B-15.
// Synthetic people only (D-45, D-73).
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import type { getTrend, listPatientTests, ResponseOf } from '@labflow/contracts';
import { asOwner, call, join, setUp, sign, useBench } from './bench.js';

useBench();

async function start() {
  const bench = await setUp();
  const { lab, order, testsOf, enter, patientId, itemId } = bench;
  const [admin, doctor] = [await join(lab, 'lab_admin'), await join(lab, 'pathologist')];
  await sign(lab, doctor);
  const policy = { version: 0, mode: 'single', twoPeople: false, amendmentDays: 30 };
  const set = await call(admin, 'PUT', `/labs/${lab}/settings/approval-policy`, policy);
  expect(set.statusCode, set.body).toBe(200);
  const approve = async (visit: string, test: string, version = 1) => {
    const r = await call(doctor, 'POST', `/labs/${lab}/visits/${visit}/approvals`, {
      step: 'approve',
      tests: [{ id: test, version }],
    });
    expect(r.statusCode, r.body).toBe(204);
  };
  type Options = Parameters<typeof order>[1];
  /** A visit on that day with one released result for each value. */
  const released = async (date: string, value: string, items?: Parameters<typeof order>[0], more: Options = {}) => {
    const visit = await order(items, { ...more, date });
    const [test = ''] = await testsOf(visit);
    await enter(test, value, { confirmed: true });
    await approve(visit, test);
    return { visit, test };
  }; // prettier-ignore
  const trend = async (query = '', as = doctor, test = itemId, patient = patientId) =>
    call(as, 'GET', `/labs/${lab}/patients/${patient}/trends/${test}${query}`);
  const points = async (query = '') => {
    const r = await trend(query);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<ResponseOf<typeof getTrend>>();
  };
  const tests = async (as = doctor, patient = patientId) =>
    call(as, 'GET', `/labs/${lab}/patients/${patient}/tests`);
  return { ...bench, doctor, approve, released, trend, points, tests };
}

it('shows six visits as six points, oldest first, with the right flags (REQ-LAB-13)', async () => {
  const t = await start();
  const values = ['5', '3.9', '4.0', '11.5', '11.6', '31'];
  // Entered in another order than they were taken.
  for (const i of [3, 0, 5, 1, 4, 2])
    await t.released(`2026-0${String(i + 1)}-10`, values[i] ?? '');
  const { points, test, more } = await t.points();
  expect(test).toEqual({ id: t.itemId, code: 'TST-1', name: 'Synthetic TST-1', kind: 'number', unit: 'g/L' }); // prettier-ignore
  expect(more).toBe(false);
  expect(points.map((p) => [p.collected.date, p.value, p.flag])).toEqual([
    ['2026-01-10', '5', 'normal'],
    ['2026-02-10', '3.9', 'low'],
    ['2026-03-10', '4.0', 'normal'],
    ['2026-04-10', '11.5', 'normal'],
    ['2026-05-10', '11.6', 'high'],
    ['2026-06-10', '31', 'critical_high'],
  ]);
  expect(points.flatMap((p) => p.changed)).toEqual([]);
  expect((await t.points('?from=2026-05-10')).points.map((p) => p.value)).toEqual(['11.6', '31']);
});

it('leaves out what is not released, and follows an amendment once it is', async () => {
  const t = await start();
  const waiting = await t.order(undefined, { date: '2026-01-03' });
  const [first = ''] = await t.testsOf(waiting);
  await t.enter(first, '9');
  // Nothing released yet: the test is not in the list, and has no trend.
  expect((await t.tests()).json()).toEqual({ data: [] });
  expect((await t.trend()).statusCode).toBe(404);
  const { visit, test } = await t.released('2026-02-01', '5');
  const values = async () => (await t.points()).points.map((p) => p.value);
  expect(await values()).toEqual(['5']);
  const amended = await call(t.doctor, 'POST', `/labs/${t.lab}/order-tests/${test}/amendments`, {
    version: 1, value: '6', note: null, reason: 'Synthetic reason', confirmed: false,
  }); // prettier-ignore
  expect(amended.statusCode, amended.body).toBe(200);
  expect(await values()).toEqual(['5']);
  await t.approve(visit, test, 2);
  expect(await values()).toEqual(['6']);
});

it('marks where the unit or the range changed, and not when the numbers are the same', async () => {
  const t = await start();
  await t.released('2026-01-10', '5');
  /** A range never changes. The old one ends, and another takes its place. */
  const range = async (low: string, high: string) => {
    await asOwner(
      t.lab,
      sql`UPDATE app.reference_ranges SET ended_at = now() WHERE ended_at IS NULL`,
    );
    await asOwner(t.lab, sql`INSERT INTO app.reference_ranges (tenant_id, catalog_item_id, sort_order, decimals, from_months, low, high)
      VALUES (${t.lab}, ${t.itemId}, 1, 1, 0, ${low}, ${high})`); // prettier-ignore
  };
  await range('4', '11.50');
  await t.released('2026-02-10', '5');
  await range('4', '10');
  await t.released('2026-03-10', '5');
  await asOwner(t.lab, sql`UPDATE app.catalog_items SET unit = 'mg/dL'`);
  await t.released('2026-04-10', '5');
  const { points, test } = await t.points();
  expect(points.map((p) => p.changed)).toEqual([[], [], ['range'], ['unit']]);
  // What was true on the day stays.
  expect(points.map((p) => p.unit)).toEqual(['g/L', 'g/L', 'g/L', 'mg/dL']);
  expect(test.unit).toBe('mg/dL');
});

it('lists the tests of a package one by one, and counts each', async () => {
  const t = await start();
  const yes = await t.addTest('TST-2', { kind: 'binary' });
  const pack = await t.addPackage('TST-3', [t.itemId, yes]);
  await t.released('2026-01-10', '5');
  const visit = await t.order([[pack, t.itemId, yes]], { date: '2026-02-10' });
  for (const test of await t.testsOf(visit)) {
    const [kind] = await asOwner(
      t.lab,
      sql`SELECT snapshot->>'kind' AS kind FROM app.order_tests WHERE id = ${test}`,
    );
    await t.enter(test, kind?.['kind'] === 'binary' ? 'positive' : '6');
    await t.approve(visit, test);
  }
  const { data } = (await t.tests()).json<ResponseOf<typeof listPatientTests>>();
  expect(data.map((d) => [d.code, d.kind, d.results])).toEqual([
    ['TST-1', 'number', 2],
    ['TST-2', 'binary', 1],
  ]);
});

it('is only for who may read results, one patient at a time, and every look is recorded', async () => {
  const t = await start();
  await t.released('2026-01-10', '5');
  for (const role of ['receptionist', 'finance_officer'] as const) {
    const who = await join(t.lab, role);
    expect((await t.trend('', who)).statusCode).toBe(403);
    expect((await t.tests(who)).statusCode).toBe(403);
  }
  const other = await t.addPatient('TST-0002');
  expect((await t.tests(t.doctor, other)).json()).toEqual({ data: [] });
  expect((await t.trend('', t.doctor, t.itemId, other)).statusCode).toBe(404);
  expect((await t.tests(t.doctor, t.itemId)).statusCode).toBe(404);
  expect((await t.trend('?from=yesterday')).statusCode).toBe(400);
  await t.trend();
  const seen = await asOwner(
    t.lab,
    sql`SELECT entity_id FROM audit.audit_events
         WHERE actor_user_id = ${t.doctor} AND action ILIKE '%trend%'`,
  );
  expect(seen.length).toBeGreaterThan(0);
  expect(JSON.stringify(seen)).not.toContain('Test Patient');
});

it('records every export before it answers, without a name (REQ-LAB-14)', async () => {
  const t = await start();
  await t.released('2026-01-10', '5');
  await t.released('2026-02-10', '6');
  const take = (body: object = {}, as = t.doctor, patient = t.patientId) =>
    call(as, 'POST', `/labs/${t.lab}/patients/${patient}/trends/${t.itemId}/export`, {
      format: 'png',
      from: null,
      ...body,
    });
  const events = () =>
    asOwner(
      t.lab,
      sql`SELECT entity_type, entity_id, actor_user_id, changes FROM audit.audit_events
           WHERE action = 'export.trend' ORDER BY seq`,
    );
  const done = await take();
  expect(done.statusCode, done.body).toBe(200);
  expect(done.json()).toMatchObject({ patientNumber: 'TST-0001' });
  expect(done.body).not.toContain('Test Patient');
  expect((await take({ from: '2026-02-01' })).statusCode).toBe(200);
  const event = (from: string | null, results: number) => ({
    entity_type: 'patients',
    entity_id: t.patientId,
    actor_user_id: t.doctor,
    changes: { testId: t.itemId, format: 'png', from, results },
  });
  expect(await events()).toEqual([event(null, 2), event('2026-02-01', 1)]);

  // A PDF comes back in the answer. Nothing is stored.
  const pdf = await take({ format: 'pdf' });
  expect(pdf.statusCode, pdf.body).toBe(200);
  expect(pdf.headers['content-disposition']).toBe('attachment; filename="trend.pdf"');
  expect(pdf.headers['cache-control']).toBe('no-store');
  const bytes = Buffer.from(pdf.json<{ pdf: string }>().pdf, 'base64');
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(await asOwner(t.lab, sql`SELECT 1 FROM app.files WHERE kind NOT IN ('signature', 'logo')`)).toEqual([]); // prettier-ignore
  expect((await events()).at(-1)).toMatchObject({ changes: { format: 'pdf', results: 2 } });

  // Ten an hour for each person. Another one still can.
  for (let i = 3; i < 10; i++) expect((await take()).statusCode).toBe(200);
  const over = await take();
  expect([over.statusCode, Number(over.headers['retry-after']) > 3500]).toEqual([429, true]);
  const other = await join(t.lab, 'pathologist');
  expect((await take({}, other)).statusCode).toBe(200);
  const before = (await events()).length;
  expect(before).toBe(11);

  // Nothing of these leaves a record, because nothing left.
  for (const role of ['receptionist', 'finance_officer'] as const) {
    expect((await take({}, await join(t.lab, role))).statusCode).toBe(403);
  }
  expect((await take({ from: '2029-01-01' }, other)).statusCode).toBe(404);
  expect((await take({}, other, await t.addPatient('TST-0002'))).statusCode).toBe(404);
  expect((await take({ format: 'gif' })).statusCode).toBe(400);
  await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'pending_review' WHERE id = ${t.lab}`);
  const early = await take({}, other);
  expect([early.statusCode, early.json<{ code: string }>().code]).toEqual([403, 'LAB_NOT_VERIFIED']); // prettier-ignore
  await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'suspended' WHERE id = ${t.lab}`);
  const admin = await join(t.lab, 'lab_admin');
  expect((await take({}, admin)).json()).toMatchObject({ code: 'LAB_READ_ONLY' });
  expect(await events()).toHaveLength(before);
});
